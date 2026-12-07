import { randomUUID } from "node:crypto"
import type Anthropic from "@anthropic-ai/sdk"
import type { Notify, SendEmail } from "../v1/accounts.ts"
import { SEED_CALLS_PER_ENDPOINT } from "../v1/seeding.ts"
import type { ApiReviewStore, SeedingRequest } from "../v1/store.ts"
import type { ToolOutput } from "./tools.ts"

// Works through paid seeding requests one at a time. Each run is one Claude
// Managed Agents session with a hard dollar budget; its custom tool calls are
// answered here, so the wallet and every spending rule stay on our server.

export interface SeedingWorkerDeps {
  store: ApiReviewStore
  client: Anthropic
  agentId: string
  environmentId: string
  runTool: (
    job: SeedingRequest,
    name: string,
    input: Record<string, unknown>
  ) => Promise<ToolOutput>
  notify?: Notify | null
  sendEmail?: SendEmail | null
  // The session's spend cap, per endpoint in the request.
  budgetPerEndpointUsd?: number
  // The seeding wallet's USDC on Base, in dollars; null when unknown. A run
  // waits on the queue until the wallet can pay for all its calls.
  balanceUsd?: () => Promise<number | null>
  walletAddress?: string
  timeoutMs?: number
  pollMs?: number
  siteUrl?: string
  now?: () => Date
}

type StopReason =
  | "end_turn"
  | "budget_reached"
  | "timeout"
  | "terminated"
  | "error"
  | string

export function seedingWorker(deps: SeedingWorkerDeps) {
  const now = deps.now ?? (() => new Date())
  const timeoutMs = deps.timeoutMs ?? 30 * 60_000
  const budgetPerEndpoint = deps.budgetPerEndpointUsd ?? 2
  const siteUrl = deps.siteUrl ?? "https://402reviews.xyz"
  const sessions = deps.client.beta.sessions
  let busy = false
  let timer: ReturnType<typeof setInterval> | null = null
  // Why a run's wallet came up short mid-run, by request.
  const held = new Map<string, string>()
  // Requests we already told the admin are waiting on the wallet.
  const warned = new Set<string>()

  async function answer(job: SeedingRequest, sessionId: string, event: {
    id: string
    name: string
    input: Record<string, unknown>
  }) {
    const output = await deps.runTool(job, event.name, event.input ?? {})
    if (output.hold && !held.has(job.id)) held.set(job.id, output.hold)
    await sessions.events.send(sessionId, {
      events: [
        {
          type: "user.custom_tool_result",
          custom_tool_use_id: event.id,
          content: [{ type: "text", text: output.text }],
          ...(output.isError && { is_error: true }),
        },
      ],
    } as Parameters<typeof sessions.events.send>[1])
  }

  // Every event so far, oldest first.
  async function history(sessionId: string) {
    const events: { id: string; type: string; [key: string]: unknown }[] = []
    for await (const event of sessions.events.list(sessionId)) {
      events.push(event as (typeof events)[number])
    }
    return events
  }

  // Answers custom tool calls until the agent stops. Reconnects after a
  // dropped stream, answering anything that came in meanwhile.
  async function drive(job: SeedingRequest, sessionId: string, kickoff: boolean) {
    const deadline = (job.startedAt ?? now()).getTime() + timeoutMs
    const answered = new Set<string>()
    let first = true
    while (Date.now() < deadline) {
      const stream = await sessions.events.stream(sessionId)
      if (first && kickoff) {
        await sessions.events.send(sessionId, {
          events: [
            {
              type: "user.message",
              content: [
                {
                  type: "text",
                  text: "Run this seeding job. Start with get_job.",
                },
              ],
            },
          ],
        })
      }
      // Catch up on anything the stream missed.
      if (!first || !kickoff) {
        const past = await history(sessionId)
        for (const event of past) {
          if (event.type === "user.custom_tool_result") {
            answered.add(String(event.custom_tool_use_id))
          }
        }
        let pending = 0
        for (const event of past) {
          if (event.type === "agent.custom_tool_use" && !answered.has(event.id)) {
            pending += 1
            answered.add(event.id)
            await answer(job, sessionId, event as never)
          }
        }
        const last = [...past]
          .reverse()
          .find((event) => event.type.startsWith("session.status_"))
        if (pending === 0 && last?.type === "session.status_idle") {
          const reason = (last.stop_reason as { type?: string } | undefined)?.type
          if (reason && reason !== "requires_action") return reason
        }
        if (last?.type === "session.status_terminated") return "terminated"
      }
      first = false
      try {
        for await (const raw of stream) {
          const event = raw as { id: string; type: string; [key: string]: unknown }
          if (event.type === "agent.custom_tool_use") {
            if (answered.has(event.id)) continue
            answered.add(event.id)
            await answer(job, sessionId, event as never)
          } else if (event.type === "session.status_idle") {
            const reason = (event.stop_reason as { type?: string } | undefined)?.type
            if (reason && reason !== "requires_action") return reason
          } else if (event.type === "session.status_terminated") {
            return "terminated"
          }
          if (Date.now() > deadline) break
        }
      } catch (error) {
        console.error(`seeding stream dropped for ${job.id}: ${(error as Error).message}`)
      }
    }
    await sessions.events
      .send(sessionId, { events: [{ type: "user.interrupt" }] } as never)
      .catch(() => {})
    return "timeout"
  }

  // What a session cost at list price, in dollars.
  async function sessionCost(sessionId: string | null) {
    if (!sessionId) return null
    const session = await sessions.retrieve(sessionId).catch(() => null)
    const cents = session?.usage?.list_cost?.amount
    return cents ? Number(cents) / 100 : null
  }

  const plus = (a: number | null, b: number | null) =>
    a === null && b === null ? null : Math.round(((a ?? 0) + (b ?? 0)) * 100) / 100

  // Every call the endpoints still to review may need, in dollars.
  async function needUsd(job: SeedingRequest) {
    const results = await deps.store.seedingResults([job.id])
    const reviewed = new Set(
      results.filter((result) => result.outcome === "reviewed").map((result) => result.url)
    )
    return job.endpoints
      .filter((endpoint) => !reviewed.has(endpoint.url))
      .reduce((sum, endpoint) => sum + SEED_CALLS_PER_ENDPOINT * endpoint.priceUsd, 0)
  }

  // Why the seeding wallet can't cover a run, or null when it can (or when
  // its balance can't be read).
  async function shortfall(job: SeedingRequest) {
    const balance = (await deps.balanceUsd?.()) ?? null
    if (balance === null) return null
    const need = await needUsd(job)
    return balance + 1e-9 < need
      ? `it has $${balance.toFixed(2)}, this run needs up to $${need.toFixed(2)}`
      : null
  }

  // Puts a run the seeding wallet can't cover back on the queue. It starts
  // again in a new session, keeping its reviews, once the wallet holds enough.
  async function pause(job: SeedingRequest, why: string, costUsd: number | null) {
    const updated = await deps.store.changeSeedingRequest(
      job.id,
      {
        status: "queued",
        sessionId: null,
        startedAt: null,
        costUsd,
        error: `Waiting for the seeding wallet: ${why}`,
      },
      ["running"]
    )
    if (!warned.has(job.id)) {
      warned.add(job.id)
      const reviewed = (await deps.store.seedingResults([job.id])).filter(
        (result) => result.outcome === "reviewed"
      ).length
      await deps
        .notify?.(
          `Seeding paused: ${job.domain}`,
          [
            `The seeding wallet${deps.walletAddress ? ` ${deps.walletAddress}` : ""} is short: ${why}.`,
            `Top it up with USDC on Base and the run continues on its own. ${reviewed} of ${job.endpoints.length} endpoints reviewed so far.`,
          ].join("\n")
        )
        .catch((error: Error) => console.error(`seeding notice failed: ${error.message}`))
    }
    return updated
  }

  async function finish(job: SeedingRequest, reason: StopReason, sessionId: string | null) {
    const hold = held.get(job.id)
    held.delete(job.id)
    if (hold) return pause(job, hold, plus(job.costUsd, await sessionCost(sessionId)))
    warned.delete(job.id)
    const results = await deps.store.seedingResults([job.id])
    const byUrl = new Map(results.map((result) => [result.url, result]))
    const why =
      reason === "budget_reached"
        ? "The run hit its spending cap before this endpoint."
        : reason === "timeout"
          ? "The run ran out of time before this endpoint."
          : reason === "end_turn"
            ? "The agent finished without reviewing this endpoint."
            : `The run stopped (${reason}) before this endpoint.`
    for (const endpoint of job.endpoints) {
      if (!byUrl.has(endpoint.url)) {
        await deps.store.saveSeedingResult({
          id: `sres_${randomUUID()}`,
          requestId: job.id,
          url: endpoint.url,
          outcome: "not_run",
          reviewId: null,
          detail: why,
        })
      }
    }
    const final = await deps.store.seedingResults([job.id])
    const reviewed = final.filter((result) => result.outcome === "reviewed")
    const failed = final.filter((result) => result.outcome === "failed")
    // Earlier sessions of a paused or retried run count too.
    const costUsd = plus(job.costUsd, await sessionCost(sessionId))
    // Done when the agent got through the job; failed when nothing came of it
    // on our side, which is what a refund covers.
    const status = reviewed.length + failed.length > 0 ? "done" : "failed"
    const updated = await deps.store.changeSeedingRequest(
      job.id,
      {
        status,
        finishedAt: now(),
        costUsd,
        error: status === "failed" ? `stopped: ${reason}` : null,
      },
      ["running"]
    )
    // Free endpoint seeds a run used come back when nothing came of it.
    const free = job.endpoints.filter((endpoint) => endpoint.free).length
    if (status === "failed" && free > 0) {
      await deps.store
        .setSeedCredit({ id: `run:${job.id}`, email: job.email, endpoints: 0, reason: "run", detail: job.domain })
        .catch((error: Error) => console.error(`seed credit return failed: ${error.message}`))
    }
    const lines = job.endpoints.map((endpoint) => {
      const result = final.find((r) => r.url === endpoint.url)
      return result?.outcome === "reviewed"
        ? `- ${endpoint.url}: reviewed`
        : `- ${endpoint.url}: ${result?.outcome === "failed" ? "couldn't be reviewed" : "not run"} (${result?.detail ?? ""})`
    })
    await Promise.all([
      deps
        .notify?.(
          `Seeding ${status}: ${job.domain}`,
          [
            `${reviewed.length} reviewed, ${failed.length} couldn't be reviewed, ${job.endpoints.length - reviewed.length - failed.length} not run. Stop: ${reason}.`,
            `Paid $${job.priceUsd ?? 0}${free > 0 ? ` with ${free} free endpoint seed${free === 1 ? "" : "s"}${status === "failed" ? " (returned)" : ""}` : ""}; the agent cost $${costUsd ?? "?"} at list price.`,
            "",
            ...lines,
          ].join("\n")
        )
        .catch((error: Error) => console.error(`seeding notice failed: ${error.message}`)),
      status === "done"
        ? deps
            .sendEmail?.(
              job.email,
              `Your seeded reviews for ${job.domain} are up`,
              [
                `The seeding run for ${job.domain} is done.`,
                "",
                ...lines,
                "",
                `Read them on your API's page: ${siteUrl}/s/${job.domain}`,
                "",
                "Every seeded review is published as written and labelled \"seeded by 402reviews\". You paid for the run, not the result.",
              ].join("\n")
            )
            .catch((error: Error) => console.error(`seeding email failed: ${error.message}`))
        : Promise.resolve(),
    ])
    return updated
  }

  // A run cut off by a restart resumes its session. Any other run starts a
  // new one, so a retried or paused run doesn't wake an agent that already
  // stopped, and the endpoints it didn't review are tried again.
  async function runJob(job: SeedingRequest, resume = false) {
    let sessionId = resume ? job.sessionId : null
    try {
      let kickoff = false
      if (!sessionId) {
        if (!resume) await deps.store.dropUnreviewedResults(job.id)
        const cents = Math.max(
          50,
          Math.round(budgetPerEndpoint * 100 * Math.max(1, job.endpoints.length))
        )
        const session = await sessions.create({
          agent: deps.agentId,
          environment_id: deps.environmentId,
          title: `Seed ${job.domain}`,
          metadata: { request_id: job.id, domain: job.domain },
          budget: {
            type: "limit",
            max_list_cost: { amount: String(cents), currency: "USD" },
          },
        })
        sessionId = session.id
        await deps.store.changeSeedingRequest(job.id, { sessionId, error: null }, ["running"])
        kickoff = true
      }
      const reason = await drive(job, sessionId, kickoff)
      return await finish(job, reason, sessionId)
    } catch (error) {
      console.error(`seeding run ${job.id} failed: ${(error as Error).message}`)
      return await finish(job, `error: ${(error as Error).message.slice(0, 200)}`, sessionId)
    }
  }

  async function tick() {
    if (busy) return
    busy = true
    try {
      // A run cut off by a restart picks up its session where it left off.
      const [stale] = await deps.store.seedingRequests({ status: "running" })
      if (stale) {
        await runJob(stale, true)
        return
      }
      const job = await deps.store.claimNextSeeding(now())
      if (!job) return
      // The queue waits until the wallet can pay for the run's calls.
      const short = await shortfall(job)
      if (short) {
        await pause(job, short, job.costUsd)
        return
      }
      await runJob(job)
    } catch (error) {
      console.error(`seeding worker: ${(error as Error).message}`)
    } finally {
      busy = false
    }
  }

  return {
    start() {
      timer ??= setInterval(tick, deps.pollMs ?? 30_000)
      void tick()
      return this
    },
    stop() {
      if (timer) clearInterval(timer)
      timer = null
    },
    tick,
    runJob,
  }
}
