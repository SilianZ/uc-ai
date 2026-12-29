"use client"

import { useEffect, useRef, useState, type FormEvent } from "react"
import { useTheme } from "next-themes"
import {
  ArrowUpIcon,
  ChevronDownIcon,
  MoonIcon,
  PlusIcon,
  SquareIcon,
  SunIcon,
} from "lucide-react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group"
import { Label } from "@/components/ui/label"
import { Message, MessageContent } from "@/components/ui/message"
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller"
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  Progress,
  ProgressLabel,
  ProgressValue,
} from "@/components/ui/progress"
import { Switch } from "@/components/ui/switch"
import { replyFor } from "@/lib/noobgpt"

const suggestions = ["你好", "确实离谱", "急了？", "赢麻了"]
const allowedReplies = new Set(["典", "孝", "急", "乐", "蚌", "批", "赢", "麻"])
const MODEL_SIZE_MB = 570

type ChatMessage = {
  id: string
  text: string
  role: "user" | "assistant"
  thought?: string
  thinkingMs?: number
}

type WorkerResponse =
  | { type: "cache-status"; cached: boolean }
  | {
      type: "download-progress"
      loaded: number
      total: number
      percent: number
    }
  | { type: "model-ready" }
  | { type: "thinking-started" }
  | { type: "thinking"; text: string }
  | { type: "thinking-finished" }
  | { type: "done"; reply: string; thought: string }
  | { type: "error"; phase: "load" | "generate"; message: string }

function currentTime() {
  return performance.now()
}

function formatMegabytes(bytes: number) {
  return `${(bytes / 1_000_000).toFixed(1)} MB`
}

export default function Page() {
  const { resolvedTheme, setTheme } = useTheme()
  const [input, setInput] = useState("")
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [status, setStatus] = useState<"loading" | "thinking" | null>(null)
  const [thinkingTrace, setThinkingTrace] = useState("")
  const [error, setError] = useState("")
  const [deepThinking, setDeepThinking] = useState(false)
  const [checkingModelCache, setCheckingModelCache] = useState(false)
  const [modelReady, setModelReady] = useState(false)
  const [downloadDialogOpen, setDownloadDialogOpen] = useState(false)
  const [downloadState, setDownloadState] = useState<
    "idle" | "loading" | "error"
  >("idle")
  const [downloadError, setDownloadError] = useState("")
  const [downloadProgress, setDownloadProgress] = useState({
    loaded: 0,
    total: 0,
    percent: 0,
  })
  const nextId = useRef(0)
  const workerRef = useRef<Worker | null>(null)
  const thinkingStartedAt = useRef(0)
  const thinkingElapsedMs = useRef<number | null>(null)

  useEffect(() => {
    return () => workerRef.current?.terminate()
  }, [])

  function getWorker() {
    if (!workerRef.current) {
      const worker = new Worker(
        new URL("./noobgpt.worker.ts", import.meta.url),
        { type: "module" }
      )
      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const data = event.data
        if (data.type === "download-progress") {
          setDownloadProgress({
            loaded: data.loaded,
            total: data.total,
            percent: Math.max(0, Math.min(100, data.percent)),
          })
        } else if (data.type === "cache-status") {
          setCheckingModelCache(false)
          if (data.cached) {
            setDownloadState("loading")
            worker.postMessage({ type: "load" })
          } else {
            setDownloadState("idle")
            setDownloadDialogOpen(true)
          }
        } else if (data.type === "model-ready") {
          setModelReady(true)
          setDeepThinking(true)
          setDownloadState("idle")
          setDownloadDialogOpen(false)
        } else if (data.type === "thinking-started") {
          thinkingStartedAt.current = currentTime()
          setStatus("thinking")
        } else if (data.type === "thinking") {
          setThinkingTrace(data.text)
        } else if (data.type === "thinking-finished") {
          thinkingElapsedMs.current = currentTime() - thinkingStartedAt.current
        } else if (data.type === "done") {
          setMessages((current) => [
            ...current,
            {
              id: String(nextId.current++),
              text: allowedReplies.has(data.reply) ? data.reply : "典",
              thought: data.thought,
              role: "assistant",
              thinkingMs:
                thinkingElapsedMs.current ??
                currentTime() - thinkingStartedAt.current,
            },
          ])
          setStatus(null)
          setThinkingTrace("")
        } else if (data.type === "error") {
          if (data.phase === "load") {
            setError(data.message)
            setDownloadError(data.message)
            setDownloadState("error")
          } else {
            setError(data.message)
            setStatus(null)
          }
          setModelReady(false)
          setCheckingModelCache(false)
          setDeepThinking(false)
          worker.terminate()
          workerRef.current = null
        }
      }
      worker.onerror = (event) => {
        const message = event.message || "端侧模型运行失败"
        setError(message)
        setDownloadError(message)
        setDownloadState("error")
        setStatus(null)
        setModelReady(false)
        setCheckingModelCache(false)
        setDeepThinking(false)
        worker.terminate()
        workerRef.current = null
      }
      workerRef.current = worker
    }

    return workerRef.current
  }

  function sendMessage(value: string) {
    const text = value.trim()
    if (!text || status || downloadDialogOpen) return

    if (!deepThinking) {
      setMessages((current) => [
        ...current,
        { id: String(nextId.current++), text, role: "user" },
        {
          id: String(nextId.current++),
          text: replyFor(text),
          role: "assistant",
        },
      ])
      setInput("")
      setError("")
      return
    }

    if (!modelReady || !workerRef.current) {
      setError("端侧模型尚未准备好，请重新开启深度思考")
      return
    }

    setMessages((current) => [
      ...current,
      { id: String(nextId.current++), text, role: "user" },
    ])
    setInput("")
    setError("")
    setThinkingTrace("")
    setStatus("loading")
    thinkingStartedAt.current = 0
    thinkingElapsedMs.current = null

    workerRef.current.postMessage({ type: "generate", prompt: text })
  }

  function handleThinkingToggle(checked: boolean) {
    if (!checked) {
      setDeepThinking(false)
    } else if (modelReady) {
      setDeepThinking(true)
    } else {
      setDownloadError("")
      setDownloadProgress({ loaded: 0, total: 0, percent: 0 })
      setDownloadState("idle")
      setCheckingModelCache(true)
      getWorker().postMessage({ type: "check-cache" })
    }
  }

  function startDownload() {
    setDownloadError("")
    setDownloadProgress({ loaded: 0, total: 0, percent: 0 })
    setDownloadState("loading")
    getWorker().postMessage({ type: "load" })
  }

  function cancelDownload() {
    if (downloadState === "loading") {
      workerRef.current?.terminate()
      workerRef.current = null
    }
    setDownloadDialogOpen(false)
    setDownloadState("idle")
    setCheckingModelCache(false)
    setDeepThinking(false)
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    sendMessage(input)
  }

  function handleStop() {
    if (status === "loading") {
      workerRef.current?.terminate()
      workerRef.current = null
      setStatus(null)
      setModelReady(false)
      setDeepThinking(false)
      return
    }
    workerRef.current?.postMessage({ type: "stop" })
  }

  function handleNewChat() {
    if (status) {
      workerRef.current?.terminate()
      workerRef.current = null
      setModelReady(false)
      setDeepThinking(false)
    }
    setMessages([])
    setInput("")
    setStatus(null)
    setThinkingTrace("")
    setError("")
  }

  return (
    <div className="flex h-svh flex-col">
      <header className="flex items-center justify-between gap-2 px-6 py-3">
        <h1 className="text-sm font-semibold">NoobGPT</h1>
        <div className="flex items-center gap-2">
          <a
            className={buttonVariants({ variant: "ghost", size: "sm" })}
            href="https://github.com/SilianZ/uc-ai"
          >
            GitHub
          </a>
          <Button
            aria-label="切换主题"
            onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
            size="icon"
            title="切换主题"
            variant="ghost"
          >
            <MoonIcon className="dark:hidden" />
            <SunIcon className="hidden dark:block" />
          </Button>
          <Button className="font-normal" onClick={handleNewChat} variant="secondary">
            <PlusIcon data-icon="inline-start" />
            新对话
          </Button>
        </div>
      </header>

      <main className="mx-auto flex min-h-0 w-full flex-1 flex-col">
        {messages.length === 0 ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <Empty>
              <EmptyHeader>
                <EmptyTitle>有什么可以聊的？</EmptyTitle>
                <EmptyDescription>
                  发一条消息，看看 NoobGPT 会怎么接话。
                  <br />
                  原作者：
                  <a
                    className="underline underline-offset-4 hover:text-foreground"
                    href="https://github.com/itorr/noobgpt"
                    rel="noopener noreferrer"
                    target="_blank"
                  >
                    itorr
                  </a>
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <div className="flex flex-wrap justify-center gap-2">
                  {suggestions.map((suggestion) => (
                    <Button
                      key={suggestion}
                      onClick={() => sendMessage(suggestion)}
                      size="sm"
                      variant="outline"
                    >
                      {suggestion}
                    </Button>
                  ))}
                </div>
              </EmptyContent>
            </Empty>
          </div>
        ) : (
          <MessageScrollerProvider autoScroll>
            <MessageScroller className="flex-1">
              <MessageScrollerViewport>
                <MessageScrollerContent className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-6 py-6">
                  {messages.map((message) => (
                    <MessageScrollerItem
                      key={message.id}
                      messageId={message.id}
                      scrollAnchor={message.role === "user"}
                    >
                      <Message
                        align={message.role === "user" ? "end" : "start"}
                      >
                        <MessageContent>
                          {message.role === "user" ? (
                            <Bubble align="end" variant="muted">
                              <BubbleContent>{message.text}</BubbleContent>
                            </Bubble>
                          ) : (
                            <>
                              {message.thought !== undefined && (
                                <Collapsible defaultOpen>
                                  <CollapsibleTrigger className="group flex items-center gap-2 px-1.5 text-sm font-normal text-muted-foreground">
                                    {`思考完成，共耗时 ${((message.thinkingMs ?? 0) / 1000).toFixed(1)} 秒`}
                                    <ChevronDownIcon className="size-4 -rotate-90 group-aria-expanded:rotate-0" />
                                  </CollapsibleTrigger>
                                  <CollapsibleContent>
                                    {message.thought && (
                                      <div className="px-1.5 pt-2 text-sm whitespace-pre-wrap text-muted-foreground">
                                        {message.thought}
                                      </div>
                                    )}
                                  </CollapsibleContent>
                                </Collapsible>
                              )}
                              <div className="px-1.5 text-sm">
                                {message.text}
                              </div>
                            </>
                          )}
                        </MessageContent>
                      </Message>
                    </MessageScrollerItem>
                  ))}
                  {status && (
                    <MessageScrollerItem messageId="thinking">
                      <Message align="start">
                        <MessageContent>
                          <Collapsible defaultOpen>
                            <CollapsibleTrigger className="group flex items-center gap-2 px-1.5 text-sm font-normal text-muted-foreground">
                              <span className="shimmer">
                                {status === "loading"
                                  ? "端侧模型加载中…"
                                  : "深度思考中…"}
                              </span>
                              <ChevronDownIcon className="size-4 -rotate-90 group-aria-expanded:rotate-0" />
                            </CollapsibleTrigger>
                            <CollapsibleContent>
                              {thinkingTrace && (
                                <div className="px-1.5 pt-2 text-sm whitespace-pre-wrap text-muted-foreground">
                                  {thinkingTrace}
                                </div>
                              )}
                            </CollapsibleContent>
                          </Collapsible>
                        </MessageContent>
                      </Message>
                    </MessageScrollerItem>
                  )}
                </MessageScrollerContent>
              </MessageScrollerViewport>
              <MessageScrollerButton />
            </MessageScroller>
          </MessageScrollerProvider>
        )}

        <div className="mx-auto flex w-full max-w-2xl flex-col gap-2 px-6 pb-6">
          {error && (
            <Alert variant="destructive">
              <AlertTitle>运行失败</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <form autoComplete="off" onSubmit={handleSubmit}>
            <InputGroup>
              <InputGroupTextarea
                aria-label="给 NoobGPT 发送消息"
                className="p-3.5 placeholder:text-foreground/65"
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing
                  ) {
                    event.preventDefault()
                    sendMessage(input)
                  }
                }}
                placeholder="给 NoobGPT 发送消息…"
                value={input}
              />
              <InputGroupAddon
                align="block-end"
                className="cursor-default gap-2.5 px-3.5"
              >
                <Label
                  className="font-normal text-foreground"
                  htmlFor="deep-thinking"
                >
                  深度思考
                </Label>
                <Popover
                  open={downloadDialogOpen}
                  onOpenChange={(open) => {
                    if (!open && downloadState !== "loading") cancelDownload()
                  }}
                >
                  <PopoverTrigger
                    nativeButton={false}
                    render={
                      <Switch
                        checked={deepThinking}
                        disabled={
                          Boolean(status) ||
                          checkingModelCache ||
                          downloadState === "loading"
                        }
                        id="deep-thinking"
                        onCheckedChange={handleThinkingToggle}
                      />
                    }
                  />
                  <PopoverContent
                    align="start"
                    className="w-80"
                    side="top"
                    sideOffset={88}
                  >
                    <PopoverHeader>
                      <PopoverTitle className="font-normal">下载端侧模型</PopoverTitle>
                      <PopoverDescription>
                        启用深度思考需要下载 Qwen3-0.6B 模型，在浏览器中运行。
                        已缓存的文件可直接复用。
                      </PopoverDescription>
                    </PopoverHeader>

                    <p className="text-sm text-muted-foreground">
                      模型大小：约 {MODEL_SIZE_MB} MB
                    </p>

                    {downloadState !== "idle" && (
                      <>
                        <Progress value={downloadProgress.percent}>
                          <ProgressLabel>下载进度</ProgressLabel>
                          <ProgressValue />
                        </Progress>
                        <p className="text-xs text-muted-foreground">
                          {downloadProgress.total > 0
                            ? `${formatMegabytes(downloadProgress.loaded)} / ${formatMegabytes(downloadProgress.total)}`
                            : "正在获取模型文件信息…"}
                        </p>
                      </>
                    )}

                    {downloadError && (
                      <Alert variant="destructive">
                        <AlertTitle>模型下载失败</AlertTitle>
                        <AlertDescription>{downloadError}</AlertDescription>
                      </Alert>
                    )}

                    <div className="flex justify-end gap-2">
                      <Button
                        onClick={cancelDownload}
                        type="button"
                        variant="outline"
                      >
                        {downloadState === "loading" ? "取消下载" : "取消"}
                      </Button>
                      <Button
                        disabled={downloadState === "loading"}
                        onClick={startDownload}
                        type="button"
                      >
                        {downloadState === "loading"
                          ? "正在下载…"
                          : downloadState === "error"
                            ? "重试下载"
                            : "下载模型"}
                      </Button>
                    </div>
                  </PopoverContent>
                </Popover>
                {status ? (
                  <InputGroupButton
                    aria-label="停止生成"
                    className="ml-auto"
                    onClick={handleStop}
                    size="icon-sm"
                    type="button"
                    variant="outline"
                  >
                    <SquareIcon />
                  </InputGroupButton>
                ) : (
                  <InputGroupButton
                    aria-label="发送消息"
                    className="ml-auto"
                    disabled={!input.trim()}
                    size="icon-sm"
                    type="submit"
                    variant="default"
                  >
                    <ArrowUpIcon />
                  </InputGroupButton>
                )}
              </InputGroupAddon>
            </InputGroup>
          </form>
        </div>
      </main>
    </div>
  )
}
