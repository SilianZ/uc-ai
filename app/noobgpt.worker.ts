import {
  InterruptableStoppingCriteria,
  ModelRegistry,
  TextStreamer,
  pipeline,
} from "@huggingface/transformers"
import { replyFor } from "@/lib/noobgpt"

const MODEL = "onnx-community/Qwen3-0.6B-ONNX"
const SYSTEM_PROMPT =
  "你是一位中文对话助手。思考内容会直接展示给用户，因此只写与原话有关的实质判断，不解释自己在执行什么任务，不讨论回复策略、规则、隐藏意图或不存在的对话历史。简短输入只需简短判断；复杂问题才展开相关疑点。避免循环复述。"

type Generator = Awaited<ReturnType<typeof pipeline<"text-generation">>>
type ChatTurn = { role: "system" | "user"; content: string }

let generatorPromise: Promise<Generator> | null = null
let activeStop: InterruptableStoppingCriteria | null = null

function getGenerator() {
  if (!generatorPromise) {
    const files = new Map<string, { loaded: number; total: number }>()
    let hasAggregateProgress = false

    generatorPromise = pipeline("text-generation", MODEL, {
      device: "webgpu",
      dtype: "q4f16",
      progress_callback: (progress) => {
        if (progress.status === "progress_total") {
          hasAggregateProgress = true
          self.postMessage({
            type: "download-progress",
            loaded: progress.loaded,
            total: progress.total,
            percent: progress.progress,
          })
        } else if (progress.status === "progress" && !hasAggregateProgress) {
          files.set(progress.file, {
            loaded: progress.loaded,
            total: progress.total,
          })
          const values = Array.from(files.values())
          const loaded = values.reduce((sum, file) => sum + file.loaded, 0)
          const total = values.reduce((sum, file) => sum + file.total, 0)
          self.postMessage({
            type: "download-progress",
            loaded,
            total,
            percent: total > 0 ? (loaded / total) * 100 : 0,
          })
        }
      },
    })
  }
  return generatorPromise
}

function answerFrom(raw: string) {
  return (raw.includes("</think>") ? raw.split("</think>").at(-1)! : raw)
    .replace(/<\|[^>]+\|>/g, "")
    .trim()
}

function thinkingFrom(raw: string) {
  const start = raw.indexOf("<think>")
  if (start < 0) return ""

  const afterStart = raw.slice(start + "<think>".length)
  const end = afterStart.indexOf("</think>")
  const thinking = end < 0 ? afterStart : afterStart.slice(0, end)
  const partialTag = thinking.lastIndexOf("<")
  const trailingText = partialTag < 0 ? "" : thinking.slice(partialTag)

  return (
    partialTag >= 0 && "</think>".startsWith(trailingText)
      ? thinking.slice(0, partialTag)
      : thinking
  ).trimStart()
}

self.onmessage = async (
  event: MessageEvent<{
    type: "check-cache" | "generate" | "load" | "stop"
    prompt?: string
  }>
) => {
  if (event.data.type === "stop") {
    activeStop?.interrupt()
    return
  }

  if (event.data.type === "check-cache") {
    try {
      const cached = await ModelRegistry.is_pipeline_cached(
        "text-generation",
        MODEL,
        { device: "webgpu", dtype: "q4f16" }
      )
      self.postMessage({ type: "cache-status", cached })
    } catch {
      self.postMessage({ type: "cache-status", cached: false })
    }
    return
  }

  if (event.data.type === "load") {
    try {
      await getGenerator()
      self.postMessage({ type: "model-ready" })
    } catch (error) {
      generatorPromise = null
      self.postMessage({
        type: "error",
        phase: "load",
        message: error instanceof Error ? error.message : String(error),
      })
    }
    return
  }

  const prompt = event.data.prompt?.trim()
  if (!prompt) return

  try {
    const generator = await getGenerator()
    self.postMessage({ type: "thinking-started" })
    const stop = new InterruptableStoppingCriteria()
    activeStop = stop
    let streamedText = ""
    let thinkingFinished = false
    const streamer = new TextStreamer(generator.tokenizer, {
      skip_prompt: true,
      skip_special_tokens: true,
      callback_function: (chunk) => {
        streamedText += chunk
        self.postMessage({ type: "thinking", text: thinkingFrom(streamedText) })
        if (!thinkingFinished && streamedText.includes("</think>")) {
          thinkingFinished = true
          self.postMessage({ type: "thinking-finished" })
        }
      },
    })

    const messages: ChatTurn[] = [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: prompt },
    ]
    const promptTokenCount = generator.tokenizer.apply_chat_template(messages, {
      add_generation_prompt: true,
      return_dict: false,
      return_tensor: false,
    }).length
    const remainingTokens =
      generator.model.config.max_position_embeddings - promptTokenCount
    if (remainingTokens <= 0) {
      throw new Error("输入已超出模型的上下文长度")
    }

    const output = await generator(messages, {
      max_new_tokens: remainingTokens,
      do_sample: true,
      temperature: 0.6,
      top_p: 0.95,
      top_k: 20,
      repetition_penalty: 1.15,
      no_repeat_ngram_size: 5,
      stopping_criteria: stop,
      streamer,
    })
    activeStop = null
    const content = output[0].generated_text.at(-1)?.content
    const raw = typeof content === "string" ? content : streamedText

    self.postMessage({
      type: "done",
      reply: replyFor(answerFrom(raw) || prompt),
      thought: thinkingFrom(raw).trim(),
    })
  } catch (error) {
    activeStop = null
    generatorPromise = null
    self.postMessage({
      type: "error",
      phase: "generate",
      message: error instanceof Error ? error.message : String(error),
    })
  }
}
