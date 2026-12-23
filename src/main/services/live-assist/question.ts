/*
 * 实时听题的问题切分（纯逻辑，不碰 Electron / 计时器；供冒烟直接驱动）。
 *
 * ASR 持续吐出「已定稿文本」与「临时文本」。这里把已定稿文本的新增部分攒进
 * 问题缓冲：停说约 0.7s 且像问句就吐一个问题；不像问句就先留着，继续等下一句
 * （多句问题 / 先铺垫再提问）；安静约 2.2s 还没问句就丢掉这段闲聊。
 */

const QUIET_MS = 700;
const LONG_QUIET_MS = 2200;
const MAX_BUFFER_CHARS = 320;

const ACK_ONLY =
  /^(?:好的|好|嗯|嗯嗯|哦|噢|是的|对|行|可以|ok|okay|明白|知道了|谢谢|感谢|再见|拜拜|没问题|稍等|等一下)[。.!！,，\s]*$/i;

const QUESTION_CUES =
  /(?:吗|呢|什么|啥|怎么|怎样|如何|为什么|为啥|哪|哪里|哪个|哪位|多少|几岁|几年|几个|是否|能不能|可不可以|会不会|有没有|要不要|请问|是不是|懂了吗|明白吗|有什么问题|请(?:先|简单|简要|具体)?(?:做|来)?(?:一个|一下|一段)?(?:自我介绍|介绍|说说|谈谈|聊聊|讲讲|讲一讲|谈一谈|说一说|描述|举个例子|举例)|(?:做|来)?(?:一个|一下|一段)?(?:自我介绍|介绍|说说|谈谈|聊聊|讲讲|讲一讲|谈一谈|说一说|描述)|举个例子|你对我们|你觉得|你怎么看|你的(?:优势|缺点|不足|规划|期望|想法|看法|理解|项目|经历|职业规划|离职原因|期望薪资))/;

const STRONG_QUESTION_WORDS =
  /(?:吗|呢|什么|怎么|怎样|如何|为什么|为啥|哪|多少|是否|能不能|可不可以|会不会|有没有|请问|还是|或者)/;

function stripFiller(text: string): string {
  return text
    .replace(/^(?:嗯|啊|呃|哦|噢|好的|好|那么|那|然后|OK|ok|Okay)[，,。.!！?？\s]*/g, "")
    .trim();
}

/** 判定一段文本是否像一个面试问题（宽严适中的启发式）。 */
export function looksLikeQuestion(raw: string): boolean {
  const text = stripFiller(raw);
  if (text.length < 4) return false;
  if (ACK_ONLY.test(text)) return false;
  if (/[?？]/.test(text)) return true;
  if (QUESTION_CUES.test(text)) return true;
  // 「你在项目中负责什么」这类没打问号、也没命中上面词表的，用更强的一层兜底。
  if (STRONG_QUESTION_WORDS.test(text) && text.length <= 80) return true;
  return false;
}

function joinText(left: string, right: string): string {
  if (left === "") return right;
  if (right === "") return left;
  const last = left[left.length - 1] ?? "";
  const first = right[0] ?? "";
  // 中文片段直接拼；只有两侧都是 ASCII 字母 / 数字时才补一个空格。
  const needsSpace =
    /[A-Za-z0-9]/.test(last) && /[A-Za-z0-9]/.test(first);
  return needsSpace ? `${left} ${right}` : `${left}${right}`;
}

export class QuestionTracker {
  /** 上一条已定稿文本（累计值），用来算新增 delta。 */
  private seenFinal = "";
  /** 当前还没吐出去的问题缓冲。 */
  private buffer = "";
  private lastChangeAt = 0;

  reset(): void {
    this.seenFinal = "";
    this.buffer = "";
    this.lastChangeAt = 0;
  }

  /** 每次 ASR 更新时调用：transcript 是累计定稿，interim 是临时文本。 */
  observe(transcript: string, interim: string, now: number): void {
    const finalText = transcript.trim();
    let delta = "";
    if (finalText.startsWith(this.seenFinal)) {
      delta = finalText.slice(this.seenFinal.length);
      this.seenFinal = finalText;
    } else if (!this.seenFinal.startsWith(finalText)) {
      // 累计文本被重置 / 改写（极少见）：按新文本重新攒。
      delta = finalText;
      this.seenFinal = finalText;
    }
    const interimTrimmed = interim.trim();
    const changed =
      delta.trim() !== "" || (interimTrimmed !== "" && interimTrimmed !== this.lastInterim);
    if (delta.trim() !== "") {
      this.buffer = joinText(this.buffer, delta.trim());
      if (this.buffer.length > MAX_BUFFER_CHARS) {
        this.buffer = this.buffer.slice(-MAX_BUFFER_CHARS);
      }
    }
    this.lastInterim = interimTrimmed;
    if (changed) this.lastChangeAt = now;
  }

  private lastInterim = "";

  /** 到点检查缓冲；返回应弹出的问题（已从缓冲移除），没有返回 null。 */
  poll(now: number): string | null {
    if (this.buffer.trim() === "") return null;
    const quiet = now - this.lastChangeAt;
    if (quiet < QUIET_MS) return null;
    const candidate = this.buffer.replace(/\s+/g, " ").trim();
    if (looksLikeQuestion(candidate)) {
      this.buffer = "";
      return candidate.length > MAX_BUFFER_CHARS ? candidate.slice(-MAX_BUFFER_CHARS) : candidate;
    }
    if (quiet >= LONG_QUIET_MS) {
      // 闲聊 / 前言，不是问句：丢掉，避免越攒越长。
      this.buffer = "";
    }
    return null;
  }

  /**
   * 手动暂停时立即取题：不等 700ms 静默，也不要求命中问句启发式——
   * 优先取缓冲里攒下的问题；缓冲为空时退回临时文本里超出已定稿的那一段
   * （ASR 定稿事件可能还没追上用户按下暂停的速度）。
   */
  takeNow(): string | null {
    const buffered = this.buffer.replace(/\s+/g, " ").trim();
    this.buffer = "";
    if (buffered !== "" && (looksLikeQuestion(buffered) || buffered.length >= 4)) {
      return buffered.length > MAX_BUFFER_CHARS ? buffered.slice(-MAX_BUFFER_CHARS) : buffered;
    }
    const interim = this.lastInterim.replace(/\s+/g, " ").trim();
    if (interim !== "") {
      const finalText = this.seenFinal.replace(/\s+/g, " ").trim();
      const tail = interim.startsWith(finalText)
        ? interim.slice(finalText.length).trim()
        : interim;
      const candidate = tail === "" ? interim : tail;
      if (candidate.length >= 2) return candidate;
    }
    return buffered !== "" ? buffered : null;
  }

  /** 当前缓冲里还没定稿的问题预览（界面显示用；不修改状态）。 */
  preview(): string {
    return this.buffer.trim();
  }
}
