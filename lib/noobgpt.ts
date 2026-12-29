const REPLIES = ["典", "孝", "急", "乐", "蚌", "批", "赢", "麻"] as const

export function replyFor(text: string) {
  const hash = Array.from(text).reduce(
    (value, character) => (value * 31 + character.codePointAt(0)!) >>> 0,
    0
  )

  return REPLIES[hash % REPLIES.length]
}
