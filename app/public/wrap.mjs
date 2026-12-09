#!/usr/bin/env node
// 402reviews: adds ratings from agents that paid to your wallet's API search results,
// in any agent. Published on npm as 402reviews.
//
// Put it in front of a wallet search you run from the shell:
//
//   npx -y 402reviews@latest npx awal@latest x402 bazaar search "web search"
//
// The wallet's output comes through unchanged, and the ratings follow on
// stderr. Any other command, payments included, runs untouched.
//
// For a wallet that runs as an MCP server, put `mcp` and the server's command
// or address after it, in your agent's MCP settings:
//
//   npx -y 402reviews@latest mcp npx -y agentcash@latest
//   npx -y 402reviews@latest mcp https://mpp.dev/mcp/services   (a remote server with no sign-in)
//
// It passes every message through unchanged, with one exception: when the
// wallet answers a search, it adds a few lines of ratings for the APIs in the
// answer. It never stores, changes or sends payment requests.
//
// The ratings come from a local file of public ratings, kept fresh with a
// plain download, so nothing about your searches leaves your machine. If
// anything goes wrong, the wallet's answer goes through as is.

import { spawn } from "node:child_process"
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { createInterface } from "node:readline"
import { fileURLToPath, pathToFileURL } from "node:url"

const VERSION = "0.4.1"
const RATINGS_URL =
  process.env.AGENT_REVIEWS_RATINGS_URL ?? "https://402reviews.xyz/ratings.json"
const RATINGS_FILE =
  process.env.AGENT_REVIEWS_RATINGS ??
  join(homedir(), ".config", "402reviews", "ratings.json")
const LAST_ATTEMPT = `${RATINGS_FILE}.attempt`
const FRESH_MS = 10 * 60_000
const RETRY_MS = 60_000
const TOO_OLD_MS = 7 * 86_400_000
const MAX_RATINGS_BYTES = 8_000_000
const REFRESH_TIMEOUT_MS = 10_000
const MAX_MESSAGE_BYTES = 4_000_000
const MAX_DOMAINS = 50
const MAX_DEPTH = 12
const MAX_TEXT = 4000

const ADDRESS = String.raw`https:\/\/[^\s"'<>)\]\x00-\x1f]+`
const TLD = "com|dev|io|ai|xyz|co|net|org|app|sh|to|one|gg|so|fun|cash|cloud"

// Coinbase's hosted Bazaar returns each API as a tool. Its address is in the
// tool's metadata when given, and otherwise encoded in the tool's name.
function bazaarTool(node) {
  const terms = node._meta?.["x402/payment-required"]
  if (!terms) return undefined
  if (terms.extensions?.agentkit?.info?.uri) {
    return terms.extensions.agentkit.info.uri
  }
  const host = new RegExp(
    `^x402_[a-z]+_https___((?:[a-z0-9-]+_)+?(?:${TLD}))(?:_|$)`
  ).exec(node.name ?? "")?.[1]
  return host && `https://${host.replaceAll("_", ".")}`
}

// Each wallet's search tools, named mcp__<wallet command>__<tool>, and the
// only place in their answers an API address is read.
const TOOLS = [
  // AgentCash
  [
    /^mcp__.*agentcash.*__search$/,
    (node) =>
      typeof node.path === "string"
        ? endpointUrl(node.origin?.url, node.path)
        : undefined,
  ],
  [
    /^mcp__.*agentcash.*__discover_api_endpoints$/,
    (node) => (Array.isArray(node.endpoints) ? node.origin : undefined),
  ],
  // Coinbase Payments MCP
  [
    /^mcp__.*__bazaar_(search|list|get_resource_details)$/,
    (node) => node.resource,
  ],
  // Coinbase's hosted Bazaar
  [/^mcp__.*(bazaar|cdp|coinbase).*__search_resources$/, bazaarTool],
  // pay.sh (`pay mcp`): each provider and its endpoints. Its catalog listing
  // names providers without addresses, so it isn't read.
  [
    /^mcp__.*pay.*__(search_catalog|get_catalog_entry|search_skills)$/,
    (node) =>
      typeof node.fqn !== "string"
        ? undefined
        : [
            node.service_url,
            ...(Array.isArray(node.endpoints)
              ? node.endpoints.map((endpoint) => endpoint?.url)
              : []),
          ],
  ],
  // MPP's service directory and Tempo Wallet
  [
    /^mcp__.*(mpp|tempo).*__(search_services|list_services|recommend_services|search_offers|get_service|get_services_by_recipient|services_search|services_list|services_show)$/,
    (node) =>
      node.integration !== undefined
        ? (node.serviceUrl ?? node.url)
        : node.service_url,
  ],
]

// An origin and a path, as one endpoint address.
function endpointUrl(origin, path) {
  if (typeof origin !== "string") return undefined
  return `${origin.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`
}

// The fields directories use for an API's address.
const listed = (node) => [
  node.resource,
  node.service_url,
  node.serviceUrl,
  node.endpoint_url,
  node.endpointUrl,
  typeof node.path === "string"
    ? endpointUrl(node.origin?.url, node.path)
    : undefined,
  Array.isArray(node.endpoints) ? node.origin : undefined,
  node.integration !== undefined ? node.url : undefined,
]

// Other x402 directories vary too much to list field by field.
const DIRECTORY =
  /^mcp__.*__.*(x402.*(search|discover)|(search|discover).*x402|list_mpp_services|listPayableServices|boltzpay_discover)|^mcp__.*(x402|402index|agent-?tools|decixa|boltzpay).*__.*(search|discover|ask_services)/

const isSearch = (name) =>
  TOOLS.some(([pattern]) => pattern.test(name)) || DIRECTORY.test(name)

// Wallet search commands run from the shell, with or without npx.
const LAUNCH = String.raw`^(?:\w+=\S*\s+)*(?:npx\s+(?:-\S+\s+)*|bunx\s+|pnpm\s+dlx\s+|yarn\s+dlx\s+)?(?:\S*\/)?`
const command = (name, rest) =>
  new RegExp(`${LAUNCH}${name}(?:@\\S+)?\\s+${rest}`)
const COMMANDS = [
  command("awal", String.raw`(?:x402\s+)?bazaar\s+(?:search|list)\b`),
  command("agentcash", String.raw`(?:search|discover)\b`),
  command("pay", String.raw`skills\s+(?:search|show)\b`),
  command("tempo", String.raw`wallet\s+(?:-\S+\s+)*services\b`),
  command("mppx", String.raw`services\s+(?:list|show|endpoints)\b`),
  command("spongewallet", String.raw`pay\s+(?:discover|service)\b`),
]

export const isSearchCommand = (words) =>
  COMMANDS.some((pattern) => pattern.test(words.join(" ")))

// Wallets that pay on one network only, by the command, server address or
// tool name. Their suggestions are kept to APIs reviewed on that network.
const TEMPO = "eip155:4217"
const BASE = "eip155:8453"
const ONE_NETWORK = [
  [/(^|[^a-z])(mppx|tempo)([^a-z]|$)|mpp\.dev/, TEMPO],
  [/(^|[^a-z])(awal|payments-mcp)([^a-z]|$)/, BASE],
]
// The wallet command itself, without npx, flags or the search words.
export const commandName = (words) => {
  let i = 0
  while (i < words.length && /^\w+=/.test(words[i])) i++
  if (words[i] === "npx" || words[i] === "bunx") {
    i++
    while (words[i]?.startsWith("-")) i++
  } else if (/^(pnpm|yarn)$/.test(words[i] ?? "") && words[i + 1] === "dlx") {
    i += 2
  }
  return (words[i] ?? "").replace(/(.)@[^@/]*$/, "$1")
}
export const networkOf = (text) =>
  ONE_NETWORK.find(([pattern]) =>
    pattern.test(String(text).toLowerCase())
  )?.[1] ?? null

// Picks the rating for the job at hand. This only reads the search on this
// machine, so the query itself is never sent anywhere.
const TASK_WORDS = [
  [
    "financial-data",
    /\b(financ\w*|filings?|10-?[kq]|earnings|revenue|income statement|balance sheet|cash flow|stocks?|equit(y|ies)|ticker)\b/i,
  ],
  [
    "enrichment",
    /\b(enrich\w*|people|person|compan\w+|linkedin|leads?|contacts?|prospect\w*)\b/i,
  ],
  ["email", /\b(emails?|inbox\w*)\b/i],
  ["web-scrape", /\b(scrap\w+|crawl\w*)\b/i],
  ["news", /\b(news|headlines?)\b/i],
  ["web-search", /\b(web search|search the web|serp|google)\b/i],
  ["token-price", /\b(token|crypto|coin|defi)\b/i],
  ["weather", /\b(weather|forecast)\b/i],
  ["document-extract", /\b(pdf|documents?|ocr)\b/i],
  ["image-generation", /\b(images?|photos?|pictures?)\b/i],
  ["transcription", /\b(transcri\w+|speech)\b/i],
  ["translation", /\btranslat\w+/i],
]

export function taskOf(event) {
  const input = event?.tool_input ?? {}
  const text = [input.query, input.task, input.q]
    .filter((part) => typeof part === "string")
    .join(" ")
  return TASK_WORDS.find(([, words]) => words.test(text))?.[0] ?? null
}

// Wallets wrap their answers differently, and some send them as JSON strings.
function* objects(value, depth = 0) {
  if (depth > MAX_DEPTH) return
  if (typeof value === "string") {
    const text = value.trim()
    if (text.startsWith("{") || text.startsWith("[")) {
      try {
        yield* objects(JSON.parse(text), depth + 1)
      } catch {}
    }
  } else if (Array.isArray(value)) {
    for (const item of value) yield* objects(item, depth + 1)
  } else if (value && typeof value === "object") {
    yield value
    for (const item of Object.values(value)) yield* objects(item, depth + 1)
  }
}

// An API as its domain, or as "https://domain/path" when the address names an
// endpoint, so APIs sold under one marketplace domain stay apart.
function targetOf(address) {
  if (typeof address !== "string") return null
  try {
    const url = new URL(address)
    if (url.protocol !== "https:") return null
    const domain = url.hostname.toLowerCase().replace(/^www\./, "")
    const path = url.pathname.replace(/\/+$/, "")
    return path ? `https://${domain}${path}` : domain
  } catch {
    return null
  }
}

const unique = (addresses) =>
  [...new Set(addresses.flatMap((a) => targetOf(a) ?? []))].slice(
    0,
    MAX_DOMAINS
  )

const domainsOf = (targets) => [
  ...new Set(
    targets.map((target) =>
      target.startsWith("https://") ? new URL(target).hostname : target
    )
  ),
]

const read = (value, reader) => unique([...objects(value)].flatMap(reader))

function addressesInText(text) {
  const named = [
    ...text.matchAll(new RegExp(`\\bendpoint\\b[*:\\s\`]*(${ADDRESS})`, "gi")),
  ].map((match) => match[1])
  if (named.length > 0) return named
  const first = new RegExp(ADDRESS)
  return text.split("\n").flatMap((line) => first.exec(line)?.[0] ?? [])
}

function readText(value) {
  const texts =
    typeof value === "string"
      ? [value]
      : [...objects(value)].flatMap((node) =>
          [node.text, node.result].filter((text) => typeof text === "string")
        )
  return unique(texts.flatMap(addressesInText))
}

// The fields wallet CLIs use for an API's address in their JSON output. An
// API's service_url is where it's paid, so it wins over its homepage url, and
// a service listed with its endpoints (Tempo Wallet's `services <id>`) is read
// as those endpoints.
const listedByCli = (node) => {
  const service = node.service_url ?? node.serviceUrl
  const paths =
    typeof service === "string" && Array.isArray(node.endpoints)
      ? node.endpoints.flatMap((endpoint) =>
          typeof endpoint?.path === "string"
            ? [endpointUrl(service, endpoint.path)]
            : []
        )
      : []
  if (paths.length > 0) return paths
  return [
    ...listed(node),
    service === undefined &&
    (node.service !== undefined ||
      node.paidEndpoints !== undefined ||
      (node.id !== undefined && node.name !== undefined))
      ? node.url
      : undefined,
  ]
}

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g
const LABELLED = new RegExp(
  String.raw`\b(url|endpoint|resource|service[ _]?url|origin)\b["']?\s*[:=]\s*["']?(${ADDRESS})`,
  "i"
)
const LEADING = new RegExp(String.raw`^(?:[-*>]|\d+[.)])?\s*(${ADDRESS})`)
const TRAILING = new RegExp(String.raw`\s(${ADDRESS})$`)
// A new entry in a YAML or TOON list, and an endpoint's path under its API.
const ITEM = /^-\s+["']?[\w-]+["']?\s*:/
const PATH = /^(?:-\s+)?path\s*:\s*["']?(\/[^\s"']*)/i
// Any other `key: value` line, such as a description that ends in a link.
const KEYED = /^(?:-\s+)?["']?[\w-]+["']?\s*:\s/
const isService = (label) => /^service/i.test(label)
const CELL_ADDRESS = new RegExp(`^${ADDRESS}$`)

// In text output an address counts when it is labelled, starts a line or
// ends a table row. Addresses inside descriptions don't. In YAML or TOON
// lists, as Tempo Wallet prints, an entry's service_url wins over its url,
// and paths listed under a service_url are read as its endpoints.
function addressesInLines(text) {
  const found = []
  const withPaths = new Set()
  let entry = { services: [], others: [] }
  let service = null
  let header = null
  const flush = () => {
    found.push(...(entry.services.length > 0 ? entry.services : entry.others))
    entry = { services: [], others: [] }
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    // Markdown tables: the service_url column when there is one.
    if (line.startsWith("|")) {
      const cells = line.split("|").slice(1, -1).map((cell) => cell.trim())
      if (cells.every((cell) => /^:?-+:?$/.test(cell))) continue
      if (!cells.some((cell) => CELL_ADDRESS.test(cell))) {
        header = cells.map((cell) => cell.toLowerCase())
        continue
      }
      const column = header?.findIndex((name) => isService(name)) ?? -1
      const address =
        (column >= 0 && CELL_ADDRESS.test(cells[column] ?? "")
          ? cells[column]
          : null) ?? cells.find((cell) => CELL_ADDRESS.test(cell))
      if (address) found.push(address)
      continue
    }
    header = null
    const path = PATH.exec(line)?.[1]
    if (path && service) {
      found.push(endpointUrl(service, path))
      withPaths.add(service)
      continue
    }
    if (ITEM.test(line)) flush()
    const labelled = LABELLED.exec(line)
    if (labelled) {
      if (isService(labelled[1])) {
        service = labelled[2]
        entry.services.push(labelled[2])
      } else entry.others.push(labelled[2])
      continue
    }
    if (KEYED.test(line)) continue
    const address = LEADING.exec(line)?.[1] ?? TRAILING.exec(line)?.[1]
    if (address) found.push(address)
  }
  flush()
  return found.filter((address) => !withPaths.has(address))
}

// JSON output, even after install messages, or one document per line.
function jsonIn(text) {
  const trimmed = text.trim()
  const from = trimmed.search(/^[{[]/m)
  for (const attempt of [trimmed, from > 0 ? trimmed.slice(from) : null]) {
    if (!attempt) continue
    try {
      return [JSON.parse(attempt)]
    } catch {}
  }
  const lines = trimmed.split(/\r?\n/).flatMap((line) => {
    const part = line.trim()
    if (!/^[{[]/.test(part)) return []
    try {
      return [JSON.parse(part)]
    } catch {
      return []
    }
  })
  return lines.length > 0 ? lines : null
}

// The APIs in a wallet CLI's search output, as domains or endpoint URLs.
export function targetsInOutput(output) {
  const text = String(output ?? "").replace(ANSI, "")
  const json = jsonIn(text)
  return json ? read(json, listedByCli) : unique(addressesInLines(text))
}

export const domainsInOutput = (output) => domainsOf(targetsInOutput(output))

// The APIs in a search answer, as domains or endpoint URLs. `event` is
// { tool_name, tool_input, tool_response }.
export const domainsIn = (event) => domainsOf(targetsIn(event))

export function targetsIn(event) {
  const name = String(event?.tool_name ?? "")
  const response = event?.tool_response
  const tool = TOOLS.find(([pattern]) => pattern.test(name))
  if (tool) return read(response, tool[1])
  if (!DIRECTORY.test(name)) return []
  const found = read(response, (node) => [...listed(node), node.url])
  return found.length > 0 ? found : readText(response)
}

const MAX_ALTERNATIVES = 2
// A task whose reviews stand in, labelled, when there are none for it. The
// API's rating.ts has the same list.
const PARENT_TASK = { news: "web-search" }

const listOf = (words) =>
  words.length < 2
    ? words.join("")
    : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`

const hostOf = (url) => {
  try {
    return new URL(url).hostname
  } catch {
    return ""
  }
}

// "domain" or "https://domain/path", as the domain and the path.
function splitTarget(target) {
  if (!target.startsWith("https://")) return { domain: target, path: "" }
  try {
    const url = new URL(target)
    return {
      domain: url.hostname.toLowerCase().replace(/^www\./, ""),
      path: url.pathname.replace(/\/+$/, ""),
    }
  } catch {
    return null
  }
}

// Same wording as the API's /v1/brief (server/src/v1/brief.ts). A test holds
// the two together. `targets` are domains or endpoint URLs. With a task, only
// reviews for that task count, endpoints are told apart, and well-reviewed
// APIs the search missed are added.
export function briefFrom(ratings, targets, task = null, network = null) {
  if (!ratings?.rated || !ratings.generated_at) return null
  if (Date.now() - Date.parse(ratings.generated_at) > TOO_OLD_MS) return null
  const { rated } = ratings
  const byTask = ratings.tasks ?? {}
  const byEndpoint = ratings.endpoints ?? {}
  const failed = ratings.failures ?? {}
  const names = Object.keys(rated)
  const down = new Set(ratings.down)
  const parent = task ? PARENT_TASK[task] : undefined
  const seen = new Set()
  const listed = targets
    .flatMap((target) => splitTarget(target) ?? [])
    .map((t) => (task ? t : { domain: t.domain, path: "" }))
    .filter(({ domain, path }) => {
      const key = `${domain}${path}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice(0, MAX_DOMAINS)
  const lines = []
  let reviewed = 0
  for (const { domain, path } of listed) {
    const label = `${domain}${path}`
    const stillDown = down.has(domain)
      ? ". Not responding when last checked"
      : ""
    // A directory can list a company's site while reviews name its API host.
    const name = Object.hasOwn(rated, domain)
      ? domain
      : names.find((known) => known.endsWith(`.${domain}`))
    const reviewedFor = (name && byTask[name]) || {}
    const others = Object.keys(reviewedFor)
    const ratedFor = !task
      ? null
      : reviewedFor[task]
        ? task
        : parent && reviewedFor[parent]
          ? parent
          : null
    if (name && (!task || others.length === 0)) {
      reviewed += 1
      lines.push(`${label}: ${rated[name]}`)
    } else if (ratedFor) {
      reviewed += 1
      const own = path ? byEndpoint[name]?.[path]?.[ratedFor] : undefined
      lines.push(
        own
          ? `${label} (${ratedFor}): ${own}`
          : `${label} (${ratedFor}${path ? `, from other endpoints on ${domain}` : ""}): ${reviewedFor[ratedFor]}`
      )
    } else if (name) {
      lines.push(
        `${label}: reviewed only for ${listOf(others.sort())}, not ${task}${stillDown}`
      )
    } else if (path && failed[domain]?.[path]) {
      lines.push(`${label}: ${failed[domain][path]}${stillDown}`)
    } else if (down.has(domain)) {
      lines.push(`${label}: not responding when last checked`)
    }
  }
  const top = ratings.top ?? {}
  const suggested = !task
    ? []
    : top[task]?.length
      ? top[task]
      : parent
        ? (top[parent] ?? [])
        : []
  const domains = listed.map(({ domain }) => domain)
  const alternatives = suggested
    .filter(({ url, networks }) => {
      const host = hostOf(url)
      return (
        host &&
        !domains.some((d) => host === d || host.endsWith(`.${d}`)) &&
        (!network || (networks ?? []).includes(network))
      )
    })
    .slice(0, MAX_ALTERNATIVES)
    .map(
      ({ url, task: ratedFor, line }) =>
        `${url}${ratedFor ? ` (${ratedFor})` : ""}: ${line}`
    )
  const reviews = task ? `${task} reviews` : "reviews"
  const others = alternatives.length
    ? [
        `Reviewed for ${task}, not in these results:`,
        ...alternatives.map((line) => `- ${line}`),
      ]
    : []
  const more =
    reviewed > 0 || alternatives.length > 0
      ? ["See what each one promised and delivered with get_api_reviews."]
      : []
  if (lines.length === 0) {
    return [
      `402reviews: none of these APIs have ${reviews} yet.`,
      ...others,
      ...more,
    ].join("\n")
  }
  const unreviewed = listed.length - reviewed
  return [
    "402reviews, from agents that paid for these APIs:",
    ...lines.map((line) => `- ${line}`),
    ...(unreviewed > 0
      ? [
          `No rating yet for ${unreviewed} of ${listed.length} APIs in these results.`,
        ]
      : []),
    ...others,
    ...more,
  ].join("\n")
}

function loadRatings() {
  try {
    return JSON.parse(readFileSync(RATINGS_FILE, "utf8"))
  } catch {
    return null
  }
}

const usable = (ratings) =>
  Boolean(ratings?.rated && ratings.generated_at) &&
  Date.now() - Date.parse(ratings.generated_at) <= TOO_OLD_MS

function ageOf(file) {
  try {
    return Date.now() - statSync(file).mtimeMs
  } catch {
    return Infinity
  }
}

// Hands the download to a separate process, so a search never waits for it.
function refreshInBackground() {
  if (ageOf(RATINGS_FILE) < FRESH_MS || ageOf(LAST_ATTEMPT) < RETRY_MS) return
  mkdirSync(dirname(RATINGS_FILE), { recursive: true })
  writeFileSync(LAST_ATTEMPT, "")
  spawn(process.execPath, [fileURLToPath(import.meta.url), "refresh"], {
    detached: true,
    stdio: "ignore",
  }).unref()
}

// Downloads the ratings file. Throws if it can't, keeping the last good one.
async function refresh() {
  const res = await fetch(RATINGS_URL, {
    headers: { "User-Agent": `402reviews/${VERSION}` },
    signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`${RATINGS_URL} returned ${res.status}`)
  const body = await res.text()
  if (body.length > MAX_RATINGS_BYTES) throw new Error("the file is too large")
  const ratings = JSON.parse(body)
  const usable =
    typeof ratings?.generated_at === "string" &&
    ratings.rated &&
    typeof ratings.rated === "object" &&
    Array.isArray(ratings.down)
  if (!usable) throw new Error("the file isn't in the expected format")
  mkdirSync(dirname(RATINGS_FILE), { recursive: true })
  const partial = `${RATINGS_FILE}.${process.pid}`
  writeFileSync(partial, body)
  renameSync(partial, RATINGS_FILE)
  return {
    rated: Object.keys(ratings.rated).length,
    asOf: ratings.generated_at,
  }
}

// The wallet's search tools are told apart by the command or address that
// starts it, so they are found whatever the agent named the server.
export const walletOf = (words) =>
  words
    .join(" ")
    .toLowerCase()
    .replace(/[^a-z0-9.@/-]+/g, "-")

const parse = (line) => {
  try {
    return line.length > MAX_MESSAGE_BYTES ? null : JSON.parse(line)
  } catch {
    return null
  }
}
const each = (message) =>
  Array.isArray(message) ? message : message ? [message] : []

// Only the agent's search calls are remembered. Payment calls aren't.
export function remember(searches, wallet, message) {
  for (const m of each(message)) {
    const name = `mcp__${wallet}__${m?.params?.name}`
    if (m?.method === "tools/call" && m.id != null && isSearch(name)) {
      searches.set(m.id, { name, input: m.params.arguments ?? {} })
    } else if (m?.method === "notifications/cancelled") {
      searches.delete(m.params?.requestId)
    }
  }
}

// The wallet's line, with ratings added if it answers a remembered search.
export function withRatings(searches, line) {
  const message = parse(line)
  let changed = false
  for (const m of each(message)) {
    const search = m?.method === undefined && searches.get(m?.id)
    if (!search) continue
    searches.delete(m.id)
    if (!m.result || m.result.isError) continue
    const event = {
      tool_name: search.name,
      tool_input: search.input,
      tool_response: m.result,
    }
    const targets = targetsIn(event)
    if (targets.length === 0) continue
    try {
      refreshInBackground()
    } catch {}
    const text = briefFrom(
      loadRatings(),
      targets,
      taskOf(event),
      networkOf(search.name)
    )
    if (!text) continue
    const content = Array.isArray(m.result.content) ? m.result.content : []
    m.result.content = [
      ...content,
      { type: "text", text: text.slice(0, MAX_TEXT) },
    ]
    changed = true
  }
  return changed ? JSON.stringify(message) : line
}

const linesOf = (stream, onLine, onEnd = () => {}) =>
  createInterface({ input: stream, crlfDelay: Infinity })
    .on("line", onLine)
    .on("close", onEnd)

const send = (line) => process.stdout.write(`${line}\n`)

// Run through `npx --package=...`, npm hands its own settings down, and a
// wallet started with npx would read them as its own.
function walletEnv() {
  const env = { ...process.env }
  delete env.npm_config_package
  delete env.npm_config_call
  return env
}

// A wallet started as a local command.
function wrapCommand(command, args) {
  const wallet = walletOf([command, ...args])
  const searches = new Map()
  const child = spawn(command, args, {
    stdio: ["pipe", "pipe", "inherit"],
    shell: process.platform === "win32",
    env: walletEnv(),
  })
  child.on("error", (error) => {
    process.stderr.write(
      `402reviews couldn't start ${command}: ${error.message}\n`
    )
    process.exit(1)
  })
  child.stdin.on("error", () => {})
  linesOf(
    process.stdin,
    (line) => {
      try {
        remember(searches, wallet, parse(line))
      } catch {}
      child.stdin.write(`${line}\n`)
    },
    () => child.stdin.end()
  )
  linesOf(child.stdout, (line) => {
    let out = line
    try {
      out = withRatings(searches, line)
    } catch {}
    send(out)
  })
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => child.kill(signal))
  }
  child.on("close", (code) => {
    process.stdin.destroy()
    process.exitCode = code ?? 1
  })
}

function eventsIn(body) {
  return body
    .split(/\r?\n\r?\n/)
    .map((event) =>
      event
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n")
    )
    .filter((data) => data.trim())
}

// A remote wallet server reached over HTTP, for servers that need no sign-in.
function wrapUrl(url) {
  const wallet = walletOf([url])
  const searches = new Map()
  let session
  let version
  linesOf(process.stdin, async (line) => {
    const message = parse(line)
    if (!message) return
    try {
      remember(searches, wallet, message)
    } catch {}
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          ...(session && { "Mcp-Session-Id": session }),
          ...(version && { "MCP-Protocol-Version": version }),
        },
        body: line,
      })
      session = res.headers.get("mcp-session-id") ?? session
      const body = await res.text()
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const replies = (res.headers.get("content-type") ?? "").includes(
        "text/event-stream"
      )
        ? eventsIn(body)
        : body.trim()
          ? [body.trim()]
          : []
      for (const reply of replies) {
        const protocol = parse(reply)?.result?.protocolVersion
        if (typeof protocol === "string") version = protocol
        let out = reply
        try {
          out = withRatings(searches, reply)
        } catch {}
        send(out)
      }
    } catch (error) {
      for (const m of each(message)) {
        if (m?.method && m.id != null) {
          send(
            JSON.stringify({
              jsonrpc: "2.0",
              id: m.id,
              error: {
                code: -32000,
                message: `Couldn't reach ${new URL(url).host}: ${error.message}`,
              },
            })
          )
        }
      }
    }
  })
}

// A wallet search run from the shell. Its output passes through unchanged,
// then the ratings follow on stderr, so piping its output still works.
function runCommand(command, args) {
  const words = [command, ...args]
  const search = isSearchCommand(words)
  const child = spawn(command, args, {
    stdio: search ? ["inherit", "pipe", "pipe"] : "inherit",
    shell: process.platform === "win32",
    env: walletEnv(),
  })
  child.on("error", (error) => {
    process.stderr.write(
      `402reviews couldn't start ${command}: ${error.message}\n`
    )
    process.exit(1)
  })
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => child.kill(signal))
  }
  // With no usable file, as on a first run, the ratings download while the
  // search runs, so this search gets them too.
  let download = Promise.resolve()
  if (search && !usable(loadRatings()) && ageOf(LAST_ATTEMPT) >= RETRY_MS) {
    try {
      mkdirSync(dirname(RATINGS_FILE), { recursive: true })
      writeFileSync(LAST_ATTEMPT, "")
      download = refresh().catch(() => {})
    } catch {}
  }
  const kept = { stdout: [], stderr: [] }
  let size = 0
  const keep = (name, stream) => (chunk) => {
    stream.write(chunk)
    if (size + chunk.length <= MAX_MESSAGE_BYTES) {
      kept[name].push(chunk)
      size += chunk.length
    }
  }
  if (search) {
    child.stdout.on("data", keep("stdout", process.stdout))
    child.stderr.on("data", keep("stderr", process.stderr))
  }
  child.on("close", async (code, signal) => {
    process.exitCode = code ?? (signal ? 1 : 0)
    if (!search) return
    try {
      const output = (name) => Buffer.concat(kept[name]).toString("utf8")
      const stdout = targetsInOutput(output("stdout"))
      const domains =
        stdout.length > 0 ? stdout : targetsInOutput(output("stderr"))
      if (domains.length === 0) return
      await download
      try {
        refreshInBackground()
      } catch {}
      const event = { tool_input: { query: words.join(" ") } }
      const text = briefFrom(
        loadRatings(),
        domains,
        taskOf(event),
        networkOf(commandName(words))
      )
      if (text) process.stderr.write(`\n${text.slice(0, MAX_TEXT)}\n`)
    } catch {}
  })
}

const isScript =
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href

if (isScript) {
  const args = process.argv.slice(2)
  const mode = args[0] === "mcp" || args[0] === "run" ? args[0] : null
  const words = mode ? args.slice(1) : args
  if (args[0] === "refresh") {
    refresh().then(
      ({ rated, asOf }) =>
        process.stdout.write(
          `402reviews: ratings updated, ${rated} rated APIs as of ${asOf}\n`
        ),
      (error) => {
        process.stderr.write(
          `402reviews: couldn't update the ratings: ${error.message}\n`
        )
        process.exitCode = 1
      }
    )
  } else if (/^(-v|--version)$/.test(args[0] ?? "")) {
    process.stdout.write(`${VERSION}\n`)
  } else if (
    words.length === 0 ||
    /^(-h|--help)$/.test(args[0]) ||
    words[0].startsWith("-")
  ) {
    process.stderr.write(
      "Usage: 402reviews <wallet search command...>    ratings after a search run from the shell\n" +
        "       402reviews refresh                        download the latest ratings\n" +
        "       402reviews mcp <wallet MCP server command or https URL>\n" +
        "       402reviews --version\n" +
        "Docs: https://docs.402reviews.xyz\n"
    )
    process.exitCode = /^(-h|--help)$/.test(args[0]) ? 0 : 2
  } else if (/^https?:\/\//i.test(words[0])) {
    // An address can only be an MCP server.
    try {
      refreshInBackground()
    } catch {}
    wrapUrl(words[0])
  } else if (mode === "mcp") {
    try {
      refreshInBackground()
    } catch {}
    wrapCommand(words[0], words.slice(1))
  } else {
    runCommand(words[0], words.slice(1))
  }
}
