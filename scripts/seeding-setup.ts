// Creates the seeding agent and its environment on Claude Managed Agents, or
// updates the agent when SEED_AGENT_ID is already set. Run once, then set the
// printed IDs as SEED_AGENT_ID and SEED_ENVIRONMENT_ID on the server.
//
//   ANTHROPIC_API_KEY=... npm run seeding:setup
import Anthropic from "@anthropic-ai/sdk"
import {
  seedingAgentDefinition,
  seedingEnvironmentDefinition,
} from "../server/src/seeding/agent.ts"

const client = new Anthropic()
const agentId = process.env.SEED_AGENT_ID
let environmentId = process.env.SEED_ENVIRONMENT_ID

if (!environmentId) {
  const environment = await client.beta.environments.create(
    seedingEnvironmentDefinition()
  )
  environmentId = environment.id
  console.log(`created environment ${environmentId}`)
}

const definition = seedingAgentDefinition()
const agent = agentId
  ? await client.beta.agents.update(agentId, {
      description: definition.description,
      model: definition.model,
      system: definition.system,
      tools: definition.tools,
    })
  : await client.beta.agents.create(definition)
console.log(`${agentId ? "updated" : "created"} agent ${agent.id} (version ${agent.version})`)
console.log("")
console.log(`SEED_AGENT_ID=${agent.id}`)
console.log(`SEED_ENVIRONMENT_ID=${environmentId}`)
