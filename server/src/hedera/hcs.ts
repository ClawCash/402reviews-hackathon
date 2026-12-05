import {
  AccountId,
  Client,
  PrivateKey,
  TopicCreateTransaction,
  TopicMessageSubmitTransaction,
} from "@hiero-ledger/sdk"
import {
  type HederaNetwork,
  MIRROR_NODES,
  type TopicMessage,
} from "../../../shared/src/hcs.ts"

// Posting to HCS topics with the operator account (HEDERA_OPERATOR_ID and
// HEDERA_OPERATOR_KEY). Each message costs a fraction of a cent.

export interface Posted {
  topicId: string
  sequence: number
  transactionId: string
}

export interface HcsPublisher {
  network: HederaNetwork
  submit(topicId: string, message: TopicMessage): Promise<Posted>
}

export interface HcsTopics {
  receipts: string
  challenges: string
  keys?: string
}

export interface HcsEnv {
  HEDERA_NETWORK?: string
  HEDERA_OPERATOR_ID?: string
  HEDERA_OPERATOR_KEY?: string
  RECEIPTS_TOPIC_ID?: string
  CHALLENGES_TOPIC_ID?: string
  KEYS_TOPIC_ID?: string
}

const TOPIC = /^0\.0\.\d+$/

export function hederaNetwork(env: HcsEnv): HederaNetwork {
  const network = env.HEDERA_NETWORK ?? "testnet"
  if (network !== "testnet" && network !== "mainnet") {
    throw new Error(`HEDERA_NETWORK must be testnet or mainnet, not ${network}`)
  }
  return network
}

export const mirrorNodeFor = (env: HcsEnv) => MIRROR_NODES[hederaNetwork(env)]

// ECDSA keys as 0x hex (what the portal and our wallets use), anything else
// as DER (the portal's ED25519 keys).
export function parseOperatorKey(value: string) {
  return /^(0x)?[0-9a-fA-F]{64}$/.test(value)
    ? PrivateKey.fromStringECDSA(value)
    : PrivateKey.fromStringDer(value)
}

export function operatorClient(env: HcsEnv) {
  const id = env.HEDERA_OPERATOR_ID
  const key = env.HEDERA_OPERATOR_KEY
  if (!id || !key) return null
  const network = hederaNetwork(env)
  const client =
    network === "mainnet" ? Client.forMainnet() : Client.forTestnet()
  const privateKey = parseOperatorKey(key)
  client.setOperator(AccountId.fromString(id), privateKey)
  return { client, network, privateKey }
}

export function sdkPublisher(
  client: Client,
  network: HederaNetwork
): HcsPublisher {
  return {
    network,
    async submit(topicId, message) {
      // Testnet nodes sometimes time out. Retrying the submit is safe only
      // when it never reached the network; once it has a transaction ID, we
      // retry the receipt lookup instead, so a message is never posted twice.
      const response = await retry(() =>
        new TopicMessageSubmitTransaction({
          topicId,
          message: JSON.stringify(message),
        }).execute(client)
      )
      const receipt = await retry(() => response.getReceipt(client), 5)
      return {
        topicId,
        sequence: Number(receipt.topicSequenceNumber),
        transactionId: response.transactionId.toString(),
      }
    },
  }
}

async function retry<T>(attempt: () => Promise<T>, times = 3): Promise<T> {
  let last: unknown
  for (let i = 0; i < times; i++) {
    try {
      return await attempt()
    } catch (error) {
      last = error
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** i))
    }
  }
  throw last
}

// A topic only the operator can post to (receipts), or an open one
// (challenges, keys).
export async function createTopic(
  operator: NonNullable<ReturnType<typeof operatorClient>>,
  options: { memo: string; restricted: boolean }
) {
  let tx = new TopicCreateTransaction()
    .setTopicMemo(options.memo)
    .setAdminKey(operator.privateKey.publicKey)
  if (options.restricted) tx = tx.setSubmitKey(operator.privateKey.publicKey)
  const response = await tx.execute(operator.client)
  const receipt = await response.getReceipt(operator.client)
  if (!receipt.topicId) throw new Error("Topic creation returned no topic ID")
  return receipt.topicId.toString()
}

export function topicsFromEnv(env: HcsEnv): HcsTopics | null {
  const { RECEIPTS_TOPIC_ID: receipts, CHALLENGES_TOPIC_ID: challenges } = env
  if (!receipts || !challenges) return null
  for (const [name, id] of Object.entries({ receipts, challenges })) {
    if (!TOPIC.test(id)) throw new Error(`${name} topic ID is not 0.0.x: ${id}`)
  }
  return {
    receipts,
    challenges,
    ...(env.KEYS_TOPIC_ID ? { keys: env.KEYS_TOPIC_ID } : {}),
  }
}
