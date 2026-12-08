import { useCallback, useEffect, useRef, useState } from "react";

import { CircleAlert, Plus, X } from "lucide-react";

import type {
  JobSearchFilters,
  JobSearchPreferences,
  JobSearchPreferencesDraft,
} from "@shared/types";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useAutoSave } from "@/components/settings/use-autosave";
import { cn } from "@/lib/utils";

/** 表单草稿：数字框留字符串，空着 / 打字中途都不落盘。 */
interface PrefForm {
  minSalary: string;
  maxSalary: string;
  allowUnparsedSalary: boolean;
  allowInternship: boolean;
  allowOutsourcing: boolean;
  excludeCompanies: string[];
  excludeTitleWords: string[];
  excludeJdWords: string[];
  hrActiveMaxDays: string;
  minMatchScore: string;
  secondReview: boolean;
  keywords: string[];
  cities: string[];
}

/**
 * 「求职偏好」页（P6-C）：硬筛条件与评分开关，工作区级。
 *
 * 这些条件在**调模型之前**生效：命中就直接跳过评估并在岗位表上写明原因，
 * 不消耗 token。所以每一项都要能解释清楚，用户才知道为什么某个岗位没分。
 *
 * 左栏独立一页（不再塞进设置弹窗）：它跟着工作区走，属于求职流程的一部分。
 * 没有「保存」按钮：改动停手 400ms 自动落盘（`useAutoSave`），与浏览器设置一致。
 */
export function JobSearchPage() {
  const [prefs, setPrefs] = useState<JobSearchPreferences | null>(null);
  const [form, setForm] = useState<PrefForm | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const formRef = useRef<PrefForm | null>(null);
  formRef.current = form;
  /** 最近一次由本页保存（或从 main 拿到的初始值）的偏好，用来识别「自己的写入回声」。 */
  const seenRef = useRef<string>("");
  /** 用户正在改、还没落盘时收到的外部改动：等这次保存完再回填，避免吞掉用户的输入。 */
  const deferredRef = useRef<JobSearchPreferences | null>(null);

  const adopt = useCallback((next: JobSearchPreferences): void => {
    seenRef.current = JSON.stringify(next);
    setPrefs(next);
    const fresh = formFrom(next);
    formRef.current = fresh;
    setForm(fresh);
  }, []);

  useEffect(() => {
    let alive = true;
    void window.goodjob.jobSearch
      .get()
      .then((next) => {
        if (!alive) return;
        adopt(next);
      })
      .catch((cause: unknown) => {
        if (alive) setLoadError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      alive = false;
    };
  }, [adopt]);

  const save = useCallback(
    async (snapshot: JobSearchPreferencesDraft): Promise<void> => {
      const next = await window.goodjob.jobSearch.save(snapshot);
      seenRef.current = JSON.stringify(next);
      setPrefs(next);
      // 数组被 main 去重 / 截断过：只有在用户没继续改这一项时才回填。
      const current = formRef.current;
      if (current !== null) {
        const fresh = formFrom(next);
        const patched = reconcile(current, snapshot, fresh);
        if (patched !== null) {
          formRef.current = patched;
          setForm(patched);
        }
      }
      // 保存期间 Agent / 别的界面改过偏好：现在把它的结果补回来（本页的改动已经落盘）。
      const deferred = deferredRef.current;
      deferredRef.current = null;
      if (deferred !== null && JSON.stringify(deferred) !== JSON.stringify(next)) adopt(deferred);
    },
    [adopt],
  );

  const autosave = useAutoSave<JobSearchPreferencesDraft>(save);
  // 外部写入（Agent 工具、别的界面）广播过来：用户没有待落盘的改动时直接回填。
  const pendingRef = useRef(false);
  pendingRef.current = autosave.state === "pending" || autosave.state === "saving";
  useEffect(
    () =>
      window.goodjob.jobSearch.onChanged((next) => {
        if (JSON.stringify(next) === seenRef.current) return;
        if (pendingRef.current) {
          deferredRef.current = next;
          return;
        }
        adopt(next);
      }),
    [adopt],
  );

  /**
   * 改表单并排队保存；数字框非法时只改显示，不落盘。
   * touch 拿到的 next 是**应用这次改动之后**的表单，避免读闭包里的旧值。
   */
  const update = (apply: (prev: PrefForm) => PrefForm, touch: (next: PrefForm) => DraftFor): void => {
    const prev = formRef.current;
    if (prev === null) return;
    const next = apply(prev);
    formRef.current = next;
    setForm(next);
    const draft = touch(next);
    if (hasInvalidNumber(draft)) return;
    autosave.schedule(draft);
  };

  if (loadError !== null) {
    return (
      <div className="flex h-full flex-col overflow-hidden rounded-2xl bg-card shadow-sm">
        <PageHeader />
        <div className="min-h-0 flex-1 overflow-y-auto border-t p-6">
          <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
            <span>{loadError}</span>
          </div>
        </div>
      </div>
    );
  }

  if (prefs === null || form === null) {
    return (
      <div className="flex h-full flex-col overflow-hidden rounded-2xl bg-card shadow-sm">
        <PageHeader />
        <div className="min-h-0 flex-1 overflow-y-auto border-t p-6">
          <p className="text-sm text-muted-foreground">正在读取求职偏好…</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-2xl bg-card shadow-sm">
      <PageHeader />

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-6">
          {autosave.error !== null && (
            <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 break-words">{autosave.error}</span>
            </div>
          )}

          <section className="flex flex-col gap-4 rounded-xl border p-4">
            <div className="min-w-0">
              <Label className="text-sm font-medium">薪资期望（月薪，单位 K）</Label>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                岗位上限低于期望下限、或岗位下限超过期望上限 1.5 倍的，会被跳过。
                日薪 / 周薪 / 时薪无法与月薪比较，按「无法解析」处理。
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="pref-salary-min" className="text-xs text-muted-foreground">
                  期望下限
                </Label>
                <Input
                  id="pref-salary-min"
                  inputMode="decimal"
                  placeholder="如 25"
                  value={form.minSalary}
                  onChange={(event) =>
                    update(
                      (prev) => ({ ...prev, minSalary: event.target.value }),
                      (next) => ({
                        filters: { ...filtersOf(next), salary: salaryFrom(next.minSalary, next.maxSalary) },
                      }),
                    )
                  }
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="pref-salary-max" className="text-xs text-muted-foreground">
                  期望上限
                </Label>
                <Input
                  id="pref-salary-max"
                  inputMode="decimal"
                  placeholder="如 40"
                  value={form.maxSalary}
                  onChange={(event) =>
                    update(
                      (prev) => ({ ...prev, maxSalary: event.target.value }),
                      (next) => ({
                        filters: { ...filtersOf(next), salary: salaryFrom(next.minSalary, next.maxSalary) },
                      }),
                    )
                  }
                />
              </div>
            </div>
            <ToggleRow
              label="放行无法解析的薪资"
              description="面议、日薪、写法不规范的岗位照常评估；关掉则一律跳过。"
              checked={form.allowUnparsedSalary}
              onChange={(checked) =>
                update(
                  (prev) => ({ ...prev, allowUnparsedSalary: checked }),
                  (next) => ({ filters: { ...filtersOf(next), allowUnparsedSalary: checked } }),
                )
              }
            />
          </section>

          <section className="flex flex-col gap-4 rounded-xl border p-4">
            <div className="min-w-0">
              <Label className="text-sm font-medium">岗位类型</Label>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                实习只看标题；外包是启发式判断（标题或 JD 里出现「外包 / 驻场 / 人力外包 /
                劳务派遣 / 猎头」）。
              </p>
            </div>
            <ToggleRow
              label="接受实习 / 管培岗位"
              description="关闭后，标题含「实习 / intern / 管培」的岗位会被跳过。"
              checked={form.allowInternship}
              onChange={(checked) =>
                update(
                  (prev) => ({ ...prev, allowInternship: checked }),
                  (next) => ({ filters: { ...filtersOf(next), allowInternship: checked } }),
                )
              }
            />
            <ToggleRow
              label="接受外包 / 驻场岗位"
              description="关闭后，疑似外包岗位会被跳过（可能有误判，拿不准就先开着）。"
              checked={form.allowOutsourcing}
              onChange={(checked) =>
                update(
                  (prev) => ({ ...prev, allowOutsourcing: checked }),
                  (next) => ({ filters: { ...filtersOf(next), allowOutsourcing: checked } }),
                )
              }
            />
          </section>

          <section className="flex flex-col gap-4 rounded-xl border p-4">
            <div className="min-w-0">
              <Label className="text-sm font-medium">排除条件</Label>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                公司名要求完整相等才算命中（归一化后比较：忽略大小写、空白、标点与
                「有限公司」这类后缀），避免「法本」误伤「法本文化传媒」。
              </p>
            </div>
            <TagList
              id="pref-exclude-companies"
              label="屏蔽公司"
              placeholder="输入公司名，回车添加"
              values={form.excludeCompanies}
              onChange={(values) =>
                update(
                  (prev) => ({ ...prev, excludeCompanies: values }),
                  (next) => ({ filters: { ...filtersOf(next), excludeCompanies: values } }),
                )
              }
            />
            <TagList
              id="pref-exclude-title"
              label="标题排除词"
              placeholder="如：销售、外包，回车添加"
              values={form.excludeTitleWords}
              onChange={(values) =>
                update(
                  (prev) => ({ ...prev, excludeTitleWords: values }),
                  (next) => ({ filters: { ...filtersOf(next), excludeTitleWords: values } }),
                )
              }
            />
            <TagList
              id="pref-exclude-jd"
              label="JD 排除词"
              placeholder="如：长期出差，回车添加"
              values={form.excludeJdWords}
              onChange={(values) =>
                update(
                  (prev) => ({ ...prev, excludeJdWords: values }),
                  (next) => ({ filters: { ...filtersOf(next), excludeJdWords: values } }),
                )
              }
            />
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="pref-hr-active" className="text-xs text-muted-foreground">
                招聘者活跃度上限（天，留空 = 不限）
              </Label>
              <Input
                id="pref-hr-active"
                inputMode="numeric"
                placeholder="如 30"
                value={form.hrActiveMaxDays}
                onChange={(event) =>
                  update(
                    (prev) => ({ ...prev, hrActiveMaxDays: event.target.value }),
                    (next) => ({
                      filters: { ...filtersOf(next), hrActiveMaxDays: wholeOrNull(next.hrActiveMaxDays) },
                    }),
                  )
                }
              />
              <p className="text-xs text-muted-foreground">
                只对抓取到的岗位生效（需要页面上的「N 日内活跃」文案）；手工录入的岗位没有这项数据。
              </p>
            </div>
          </section>

          <section className="flex flex-col gap-4 rounded-xl border p-4">
            <div className="min-w-0">
              <Label className="text-sm font-medium">评分</Label>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                两周设置只影响展示与复核，不改变评分口径本身。
              </p>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="pref-min-score" className="text-xs text-muted-foreground">
                最低匹配分（低于此分在岗位表标警示色，留空 = 不标）
              </Label>
              <Input
                id="pref-min-score"
                inputMode="numeric"
                placeholder="如 60"
                value={form.minMatchScore}
                onChange={(event) =>
                  update(
                    (prev) => ({ ...prev, minMatchScore: event.target.value }),
                    (next) => ({
                      scoring: { ...next, minMatchScore: wholeOrNull(next.minMatchScore) },
                    }),
                  )
                }
              />
            </div>
            <ToggleRow
              label="临界分二次复核"
              description="总分落在 68–79 时再评一次并合并结果，减少「刚好卡在边界」的误判。每次评估会多一次模型调用。"
              checked={form.secondReview}
              onChange={(checked) =>
                update(
                  (prev) => ({ ...prev, secondReview: checked }),
                  () => ({ scoring: { secondReview: checked } }),
                )
              }
            />
          </section>

          <section className="flex flex-col gap-4 rounded-xl border p-4">
            <div className="min-w-0">
              <Label className="text-sm font-medium">搜索条件</Label>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                给自动搜索准备的字段，目前不会触发自动搜索；填了会在生成招呼语时作为关注点带出。
              </p>
            </div>
            <TagList
              id="pref-keywords"
              label="关键词"
              placeholder="如：TypeScript、支付，回车添加"
              values={form.keywords}
              onChange={(values) =>
                update(
                  (prev) => ({ ...prev, keywords: values }),
                  (next) => ({ filters: { ...filtersOf(next), keywords: values } }),
                )
              }
            />
            <TagList
              id="pref-cities"
              label="城市"
              placeholder="如：上海，回车添加"
              values={form.cities}
              onChange={(values) =>
                update(
                  (prev) => ({ ...prev, cities: values }),
                  (next) => ({ filters: { ...filtersOf(next), cities: values } }),
                )
              }
            />
          </section>

          <p className="pb-2 text-xs text-muted-foreground">
            条件全部留空时不会跳过任何岗位；改动会自动保存。
          </p>
        </div>
      </div>
    </div>
  );
}

type DraftFor = JobSearchPreferencesDraft;

/** 页头：与其它模块页一致的一条 44px 标题栏，说明这些条件的生效范围。 */
function PageHeader() {
  return (
    <div className="flex shrink-0 flex-col gap-1 border-b border-border/60 px-6 py-3">
      <h1 className="text-sm font-medium">求职偏好</h1>
      <p className="text-xs text-muted-foreground">
        这些条件在这个工作区生效：命中硬筛的岗位会直接跳过模型评估（不花 token），
        并在岗位表上写明原因。留空 / 关闭的项不参与判断。
      </p>
      <p className="text-xs text-muted-foreground">
        这是 Agent 可以直接编辑的独立配置文件：在对话里说「以后别推外包」「薪资至少 25-40」
        这类要求，它改的就是这里，改动会实时出现在本页。
      </p>
    </div>
  );
}

function ToggleRow({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <Label className="text-sm font-medium">{label}</Label>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>
      </div>
      <Switch checked={checked} aria-label={label} onCheckedChange={onChange} />
    </div>
  );
}

/** 标签输入：回车 / 失焦添加，点 × 删除；重复项直接忽略。 */
function TagList({
  id,
  label,
  placeholder,
  values,
  onChange,
}: {
  id: string;
  label: string;
  placeholder: string;
  values: string[];
  onChange: (values: string[]) => void;
}) {
  const [text, setText] = useState("");

  const add = (): void => {
    const value = text.trim();
    setText("");
    if (value === "") return;
    if (values.some((item) => item.toLowerCase() === value.toLowerCase())) return;
    onChange([...values, value]);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </Label>
      <div className="flex items-center gap-1.5">
        <Input
          id={id}
          value={text}
          placeholder={placeholder}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              add();
            }
          }}
          onBlur={add}
        />
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={`添加${label}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={add}
        >
          <Plus />
        </Button>
      </div>
      {values.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {values.map((value) => (
            <span
              key={value}
              className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-xs"
            >
              {value}
              <button
                type="button"
                aria-label={`移除 ${value}`}
                className={cn(
                  "rounded-sm text-muted-foreground outline-none",
                  "hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30",
                )}
                onClick={() => onChange(values.filter((item) => item !== value))}
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function formFrom(prefs: JobSearchPreferences): PrefForm {
  return {
    minSalary: prefs.filters.salary === null ? "" : String(prefs.filters.salary.min),
    maxSalary: prefs.filters.salary === null ? "" : String(prefs.filters.salary.max),
    allowUnparsedSalary: prefs.filters.allowUnparsedSalary,
    allowInternship: prefs.filters.allowInternship,
    allowOutsourcing: prefs.filters.allowOutsourcing,
    excludeCompanies: prefs.filters.excludeCompanies,
    excludeTitleWords: prefs.filters.excludeTitleWords,
    excludeJdWords: prefs.filters.excludeJdWords,
    hrActiveMaxDays: prefs.filters.hrActiveMaxDays === null ? "" : String(prefs.filters.hrActiveMaxDays),
    minMatchScore: prefs.scoring.minMatchScore === null ? "" : String(prefs.scoring.minMatchScore),
    secondReview: prefs.scoring.secondReview,
    keywords: prefs.filters.keywords,
    cities: prefs.filters.cities,
  };
}

/** 表单 → 硬筛条件：每次保存都送整份 filters，避免「只送一两个字段」造成状态漂移。 */
function filtersOf(form: PrefForm): JobSearchFilters {
  return {
    keywords: form.keywords,
    cities: form.cities,
    salary: salaryFrom(form.minSalary, form.maxSalary),
    allowUnparsedSalary: form.allowUnparsedSalary,
    allowInternship: form.allowInternship,
    allowOutsourcing: form.allowOutsourcing,
    excludeCompanies: form.excludeCompanies,
    excludeTitleWords: form.excludeTitleWords,
    excludeJdWords: form.excludeJdWords,
    hrActiveMaxDays: wholeOrNull(form.hrActiveMaxDays),
  };
}

/** 两个薪资框 → 区间；任一为空或非法就返回 null（= 不限）。 */
function salaryFrom(min: string, max: string): { min: number; max: number } | null {
  const low = Number(min.trim());
  const high = Number(max.trim());
  const hasLow = min.trim() !== "" && Number.isFinite(low);
  const hasHigh = max.trim() !== "" && Number.isFinite(high);
  if (!hasLow && !hasHigh) return null;
  const a = hasLow ? low : 0;
  const b = hasHigh ? high : a;
  return { min: Math.max(0, Math.min(a, b)), max: Math.max(a, b) };
}

function wholeOrNull(raw: string): number | null {
  const text = raw.trim();
  if (text === "" || !/^\d+$/.test(text)) return null;
  return Number(text);
}

/** 数字框里正打着非法值（如小数点后还没输完）时先不落盘。 */
function hasInvalidNumber(draft: DraftFor): boolean {
  const f = draft.filters ?? {};
  if (f.salary !== undefined && f.salary !== null) {
    if (!Number.isFinite(f.salary.min) || !Number.isFinite(f.salary.max)) return true;
  }
  if (f.hrActiveMaxDays !== undefined && f.hrActiveMaxDays !== null) {
    if (!Number.isFinite(f.hrActiveMaxDays)) return true;
  }
  const s = draft.scoring ?? {};
  if (s.minMatchScore !== undefined && s.minMatchScore !== null) {
    if (!Number.isFinite(s.minMatchScore)) return true;
  }
  return false;
}

/** main 回填：只替换本次保存之后用户没继续改的字段。 */
function reconcile(current: PrefForm, sent: DraftFor, fresh: PrefForm): PrefForm | null {
  const next: PrefForm = { ...current };
  let changed = false;

  if (sent.filters?.keywords !== undefined && current.keywords === sent.filters.keywords) {
    next.keywords = fresh.keywords;
    changed = true;
  }
  if (sent.filters?.cities !== undefined && current.cities === sent.filters.cities) {
    next.cities = fresh.cities;
    changed = true;
  }
  if (
    sent.filters?.excludeCompanies !== undefined &&
    current.excludeCompanies === sent.filters.excludeCompanies
  ) {
    next.excludeCompanies = fresh.excludeCompanies;
    changed = true;
  }
  if (
    sent.filters?.excludeTitleWords !== undefined &&
    current.excludeTitleWords === sent.filters.excludeTitleWords
  ) {
    next.excludeTitleWords = fresh.excludeTitleWords;
    changed = true;
  }
  if (sent.filters?.excludeJdWords !== undefined && current.excludeJdWords === sent.filters.excludeJdWords) {
    next.excludeJdWords = fresh.excludeJdWords;
    changed = true;
  }

  return changed ? next : null;
}
