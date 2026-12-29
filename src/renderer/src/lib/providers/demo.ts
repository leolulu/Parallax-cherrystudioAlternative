// Simulated local models for exploring comparison without an API key or network.
import { abortError } from '../http'
import type { ModelInfo } from '../types'
import { DEMO_MODELS } from './presets'
import type { ChatRequest, ChatResult, ProviderAdapter, StreamHandlers } from './types'

export const DEMO_COMPARE_PROMPT = '如何快速上手一门新的编程语言，并真正用它做出东西？'

type Persona = 'concise' | 'thorough' | 'skeptic'

const COMPARE_REPLIES: Record<Persona, string> = {
  concise: `第一天就做个小东西。选一个你已经熟悉的项目，比如待办清单、批量重命名脚本或简易网页采集器，用新语言重新实现。一个下午下来，语法、标准库、包管理器和常见报错就都能接触到。

只保留三个标签页：官方教程、标准库文档和速查表。开始大量写代码之前，先读一读别人写的地道代码。`,

  thorough: `## 实用的上手路线

**1. 建立整体认识（第 1 天）**
- 快速浏览一遍官方教程，暂时不用死记，先知道各类内容在哪里。
- 记下它与你熟悉语言的*不同之处*：内存模型、错误处理、并发和类型系统。

**2. 配好真正的开发工具链（第 1 天）**
- 在编辑器中配置格式化、静态检查、测试和调试工具。
- 准备 REPL 或练习项目，方便随时验证想法。

**3. 重写一个做过的项目（第 2–4 天）**
重新实现熟悉的需求，可以把*语言本身*与*业务问题*分开：

\`\`\`python
# 词频统计很适合作为第一个移植项目
from collections import Counter

words = open("book.txt", encoding="utf-8").read().lower().split()
print(Counter(words).most_common(10))
\`\`\`

**4. 持续阅读地道代码**
选择一个维护良好的该语言开源库，比较它与自己的写法。

**5. 用自己的话讲出来**
写一段笔记，记录最意外的地方。能讲清楚，最容易暴露理解上的缺口。

| 周次 | 重点 | 产出 |
|---|---|---|
| 第 1 周 | 语法与工具链 | 一个移植项目 |
| 第 2 周 | 语言习惯与标准库 | 一个带测试的小型库 |
| 第 3 周 | 生态系统 | 第一次开源贡献 |`,

  skeptic: `“最快”取决于你说的*做出东西*具体指什么。如果目标是在工作中交付功能，更快的路径是阅读团队代码库，在代码评审下做小幅修改，而不是刷教程。如果目标是应付面试，就应该把重点放在标准库和常见数据结构上。

有两个常见陷阱：
1. **教程循环**：感觉很有收获，却始终没有做出自己的东西。
2. **逐行翻译**：照搬已经熟悉的语言，形成以后还要费力纠正的习惯。

所以选择方法之前，先确定第一周要做出什么，以及如何判断它确实有效。`,
}

function personaOf(modelId: string): Persona {
  if (modelId.includes('thorough')) return 'thorough'
  if (modelId.includes('skeptic')) return 'skeptic'
  return 'concise'
}

function excerpt(text: string, max = 90): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function templated(persona: Persona, prompt: string): string {
  const topic = excerpt(prompt) || '这条消息'
  const footer = '\n\n*这是本地模拟回复。前往“设置 → 服务商”添加 API Key，即可对比真实模型。*'
  switch (persona) {
    case 'concise':
      return `关于 **“${topic}”**，我的简要建议是：先做出能运行的最小版本，用具体例子验证，再逐步完善。${footer}`
    case 'thorough':
      return `## 分步来看

**你的问题：**“${topic}”

1. **明确目标。** 好的回答应该帮你完成什么？
2. **列出约束。** 包括时间、工具和你已经掌握的知识。
3. **先做出初稿。** 可以验证的粗略版本，胜过停留在纸面上的完美计划。
4. **检查并迭代。** 对照第一步的目标检查结果。${footer}`
    case 'skeptic':
      return `在回答“${topic}”之前，值得先检查前提：问题本身是否合适，又怎样判断回答是否正确？先确定一个具体、可验证的成功标准。${footer}`
  }
}

function replyFor(request: ChatRequest): { text: string; reasoning?: string } {
  const persona = personaOf(request.model.id)
  const prompt = [...request.messages].reverse().find((m) => m.role === 'user')?.content.trim() ?? ''
  const text = prompt.includes(DEMO_COMPARE_PROMPT) ? COMPARE_REPLIES[persona] : templated(persona, prompt)
  const reasoning =
    persona === 'thorough'
      ? '先判断用户真正想问什么，列出可选方案，再结合具体例子给出结构清晰的回答。'
      : undefined
  return { text, reasoning }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError())
    const onAbort = () => {
      clearTimeout(timer)
      reject(abortError())
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

const SPEED: Record<Persona, { first: number; perChunk: number }> = {
  concise: { first: 350, perChunk: 14 },
  thorough: { first: 700, perChunk: 9 },
  skeptic: { first: 500, perChunk: 20 },
}

export const demoAdapter: ProviderAdapter = {
  async stream(request: ChatRequest, handlers: StreamHandlers): Promise<ChatResult> {
    const persona = personaOf(request.model.id)
    const { text, reasoning } = replyFor(request)
    const speed = SPEED[persona]
    await sleep(speed.first, request.signal)
    if (reasoning) {
      for (const piece of reasoning.match(/\S+\s*/g) ?? []) {
        handlers.onReasoning(piece)
        await sleep(6, request.signal)
      }
    }
    const pieces = text.match(/\s*\S+/g) ?? []
    for (const piece of pieces) {
      handlers.onText(piece)
      await sleep(speed.perChunk + Math.random() * speed.perChunk, request.signal)
    }
    const inputChars = request.messages.reduce(
      (n, m) => n + m.content.length + (m.attachments?.reduce((total, a) => total + (a.kind === 'text' ? a.text.length : 0), 0) ?? 0),
      request.system?.length ?? 0,
    )
    return { stopReason: 'end_turn', inputTokens: Math.ceil(inputChars / 4), outputTokens: Math.ceil(text.length / 4) }
  },

  async listModels(): Promise<ModelInfo[]> {
    return DEMO_MODELS.map((m) => ({ ...m }))
  },
}
