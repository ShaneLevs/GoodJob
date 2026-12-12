import { useCallback, useEffect, useRef, useState } from "react";

import { CircleAlert, Plus, X } from "lucide-react";

import type {
  CompanyFilters,
  JobFilters,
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
  excludeTitleWords: string[];
  excludeJdWords: string[];
  hrActiveMaxDays: string;
  matchCities: boolean;
  cities: string[];
  keywords: string[];
  excludeCompanies: string[];
  minEmployees: string;
  maxEmployees: string;
  onlyDoubleWeekend: boolean;
  latestOffWork: string;
  maxLaborDisputes: string;
  allowUnknown: boolean;
  minMatchScore: string;
  secondReview: boolean;
}

/**
 * 「求职偏好」页（P6-C）：硬筛条件与评分开关，工作空间级。
 *
 * 这些条件在**调模型之前**生效：命中就直接跳过评估并在岗位表上写明原因，
 * 不消耗 token。所以每一项都要能解释清楚，用户才知道为什么某个岗位没分。
 *
 * 排除条件分两个分区（对应配置里的 `filters.job` / `filters.company`）：
 * 岗位侧看 JD 与岗位字段，企业侧看公司档案与 JD 里的排班信息。企业侧经常拿不到
 * 数据（JD 不写双休、公司规模为空），所以有一个统一的「数据缺失时放行」开关。
 *
 * 左栏独立一页（不再塞进设置弹窗）：它跟着工作空间走，属于求职流程的一部分。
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

  /**
   * 落盘：送整份表单，main 返回清洗后的配置；把被夹取 / 去重过的值同步回表单。
   *
   * `snapshot` 是排队时的表单，用来判断「用户在这之后有没有继续改这一项」——
   * 改过就不回填，免得把正在输入的内容吃掉。
   */
  const save = useCallback(
    async (snapshot: PrefForm): Promise<void> => {
      const next = await window.goodjob.jobSearch.save(draftOf(snapshot));
      seenRef.current = JSON.stringify(next);
      setPrefs(next);
      const current = formRef.current;
      if (current !== null) {
        const patched = reconcile(current, snapshot, formFrom(next));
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

  const autosave = useAutoSave<PrefForm>(save);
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
   * 改表单并排队保存：先落显示，再判断数字框是否还在输入中途——非法时只改显示，不落盘。
   * 整份表单一起送（job + company + scoring），避免两次快速改动落在不同分区时互相覆盖。
   */
  const update = (apply: (prev: PrefForm) => PrefForm): void => {
    const prev = formRef.current;
    if (prev === null) return;
    const next = apply(prev);
    formRef.current = next;
    setForm(next);
    if (hasInvalidNumber(next)) return;
    autosave.schedule(next);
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
                岗位上限低于期望下限、或岗位下限高于期望上限 1.5 倍的，会被跳过。
                日薪 / 周薪 / 时薪无法与月薪比较，按「无法解析」处理。
                只填一边时，另一边不设限。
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
                    update((prev) => ({ ...prev, minSalary: event.target.value }))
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
                    update((prev) => ({ ...prev, maxSalary: event.target.value }))
                  }
                />
              </div>
            </div>
            <ToggleRow
              label="放行无法解析的薪资"
              description="面议、日薪、写法不规范的岗位照常评估；关掉则一律跳过。"
              checked={form.allowUnparsedSalary}
              onChange={(checked) =>
                update((prev) => ({ ...prev, allowUnparsedSalary: checked }))
              }
            />
          </section>

          <section className="flex flex-col gap-4 rounded-xl border p-4">
            <div className="min-w-0">
              <Label className="text-sm font-medium">岗位排除条件</Label>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                只看岗位本身：类型、标题 / JD 里的词、招聘者活跃度、Base 地。
                这部分全部用岗位记录里的字段判断，数据都在。
              </p>
            </div>
            <ToggleRow
              label="接受实习 / 管培岗位"
              description="关闭后，标题含「实习 / intern / 管培」的岗位会被跳过。"
              checked={form.allowInternship}
              onChange={(checked) => update((prev) => ({ ...prev, allowInternship: checked }))}
            />
            <ToggleRow
              label="接受外包 / 驻场岗位"
              description="外包是启发式判断：标题或 JD 里出现「外包 / 驻场 / 人力外包 / 劳务派遣 / 猎头」。"
              checked={form.allowOutsourcing}
              onChange={(checked) => update((prev) => ({ ...prev, allowOutsourcing: checked }))}
            />
            <TagList
              id="pref-exclude-title"
              label="标题排除词"
              placeholder="如：销售、外包，回车添加"
              values={form.excludeTitleWords}
              onChange={(values) => update((prev) => ({ ...prev, excludeTitleWords: values }))}
            />
            <TagList
              id="pref-exclude-jd"
              label="JD 排除词"
              placeholder="如：长期出差，回车添加"
              values={form.excludeJdWords}
              onChange={(values) => update((prev) => ({ ...prev, excludeJdWords: values }))}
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
                  update((prev) => ({ ...prev, hrActiveMaxDays: event.target.value }))
                }
              />
              <p className="text-xs text-muted-foreground">
                只对抓取到的岗位生效：需要岗位记录里有页面上的「N 日内活跃」文案。手工录入的岗位没有这项数据，不会被这条规则跳过。
              </p>
            </div>
            <TagList
              id="pref-cities"
              label="Base 城市"
              placeholder="如：上海，回车添加"
              values={form.cities}
              onChange={(values) => update((prev) => ({ ...prev, cities: values }))}
            />
            <ToggleRow
              label="只看这些城市"
              description={
                form.cities.length === 0
                  ? "先添加上面的城市才生效。岗位 Base 地是「杭州·余杭」这类写法，按包含关系匹配。"
                  : "关闭时城市只保存（给自动搜索用）；这个工作空间里手工录入的岗位也不会被城市拦。"
              }
              checked={form.matchCities}
              onChange={(checked) => update((prev) => ({ ...prev, matchCities: checked }))}
            />
          </section>

          <section className="flex flex-col gap-4 rounded-xl border p-4">
            <div className="min-w-0">
              <Label className="text-sm font-medium">企业排除条件</Label>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                看公司档案与 JD 里的公司信息：规模来自公司档案，双休与上下班时间只能从 JD
                文字里识别，劳动争议来自公司司法风险调研。识别不到的统一由最后那个开关决定。
              </p>
            </div>
            <TagList
              id="pref-exclude-companies"
              label="屏蔽公司"
              placeholder="输入公司名，回车添加"
              values={form.excludeCompanies}
              onChange={(values) => update((prev) => ({ ...prev, excludeCompanies: values }))}
            />
            <p className="-mt-2 text-xs text-muted-foreground">
              公司名要求完整相等才算命中（归一化后比较：忽略大小写、空白、标点与「有限公司」这类后缀），避免「法本」误伤「法本文化传媒」。
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="pref-scale-min" className="text-xs text-muted-foreground">
                  公司规模下限（人，留空 = 不限）
                </Label>
                <Input
                  id="pref-scale-min"
                  inputMode="numeric"
                  placeholder="如 100"
                  value={form.minEmployees}
                  onChange={(event) =>
                    update((prev) => ({ ...prev, minEmployees: event.target.value }))
                  }
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="pref-scale-max" className="text-xs text-muted-foreground">
                  公司规模上限（人，留空 = 不限）
                </Label>
                <Input
                  id="pref-scale-max"
                  inputMode="numeric"
                  placeholder="如 5000"
                  value={form.maxEmployees}
                  onChange={(event) =>
                    update((prev) => ({ ...prev, maxEmployees: event.target.value }))
                  }
                />
              </div>
            </div>
            <ToggleRow
              label="只接受双休"
              description="从 JD / 标题识别：「双休、做五休二」算符合，「大小周、单休、轮休」直接跳过；两者都没写算未知。"
              checked={form.onlyDoubleWeekend}
              onChange={(checked) => update((prev) => ({ ...prev, onlyDoubleWeekend: checked }))}
            />
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="pref-off-work" className="text-xs text-muted-foreground">
                最晚下班时间（如 19:00，留空 = 不限）
              </Label>
              <Input
                id="pref-off-work"
                placeholder="如 19:00"
                value={form.latestOffWork}
                onChange={(event) =>
                  update((prev) => ({ ...prev, latestOffWork: event.target.value }))
                }
                onBlur={() => {
                  // 输入中途（「19」「19:3」）会挡住整份表单的保存：离开这一格时
                  // 退回磁盘上的有效值，别让一个半截时间卡住其它改动。
                  const current = formRef.current;
                  if (current === null || isClockOrBlank(current.latestOffWork)) return;
                  const saved = prefs.filters.company.latestOffWork;
                  update((prev) => ({
                    ...prev,
                    latestOffWork: saved === null ? "" : formatClock(saved),
                  }));
                }}
              />
              <p className="text-xs text-muted-foreground">
                从 JD 里「9:00-18:30」「早九晚六」这类作息里取最晚的一个下班时点；解析不到算未知。
              </p>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="pref-labor" className="text-xs text-muted-foreground">
                劳动争议案件数上限（留空 = 不限）
              </Label>
              <Input
                id="pref-labor"
                inputMode="numeric"
                placeholder="如 0"
                value={form.maxLaborDisputes}
                onChange={(event) =>
                  update((prev) => ({ ...prev, maxLaborDisputes: event.target.value }))
                }
              />
              <p className="text-xs text-muted-foreground">
                取公司档案里「与员工的劳动争议」案件数；填 0 表示只接受没有公开劳动争议记录的公司。没调研过这部分信息的公司算未知。
              </p>
            </div>
            <ToggleRow
              label="企业条件数据缺失时放行"
              description="公司规模为空、JD 没写双休 / 上下班时间、没查过劳动争议时，默认不拦（宁可漏拦不误杀）。关掉后这些岗位也会被跳过，条件严但会漏掉很多岗位。"
              checked={form.allowUnknown}
              onChange={(checked) => update((prev) => ({ ...prev, allowUnknown: checked }))}
            />
          </section>

          <section className="flex flex-col gap-4 rounded-xl border p-4">
            <div className="min-w-0">
              <Label className="text-sm font-medium">搜索关键词</Label>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                不会触发自动搜索。关键词会在生成招呼语时作为关注点带给模型。
              </p>
            </div>
            <TagList
              id="pref-keywords"
              label="关键词"
              placeholder="如：TypeScript、支付，回车添加"
              values={form.keywords}
              onChange={(values) => update((prev) => ({ ...prev, keywords: values }))}
            />
          </section>

          <section className="flex flex-col gap-4 rounded-xl border p-4">
            <div className="min-w-0">
              <Label className="text-sm font-medium">评分</Label>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                这两项只影响展示与复核，不改变评分口径本身。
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
                  update((prev) => ({ ...prev, minMatchScore: event.target.value }))
                }
              />
            </div>
            <ToggleRow
              label="临界分二次复核"
              description="总分落在 68–79 时再评一次并合并结果，减少「刚好卡在边界」的误判。每次评估会多一次模型调用。"
              checked={form.secondReview}
              onChange={(checked) => update((prev) => ({ ...prev, secondReview: checked }))}
            />
          </section>

          <p className="pb-2 text-xs text-muted-foreground">
            留空的条件不参与判断；改动会自动保存。「匿名公司」是内置规则，不随这里关闭。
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
        这些条件在这个工作空间生效：命中硬筛的岗位会直接跳过模型评估（不花 token），
        并在岗位表上写明原因。留空 / 关闭的项不参与判断。
      </p>
      <p className="text-xs text-muted-foreground">
        这是 Agent 可以直接编辑的独立配置文件：在对话里说「以后别推外包」「只要双休」「薪资至少 25-40」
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
  const { job, company } = prefs.filters;
  const salary = job.salary;
  return {
    minSalary: salary?.min === null || salary?.min === undefined ? "" : String(salary.min),
    maxSalary: salary?.max === null || salary?.max === undefined ? "" : String(salary.max),
    allowUnparsedSalary: job.allowUnparsedSalary,
    allowInternship: job.allowInternship,
    allowOutsourcing: job.allowOutsourcing,
    excludeTitleWords: job.excludeTitleWords,
    excludeJdWords: job.excludeJdWords,
    hrActiveMaxDays: job.hrActiveMaxDays === null ? "" : String(job.hrActiveMaxDays),
    matchCities: job.matchCities,
    cities: job.cities,
    keywords: job.keywords,
    excludeCompanies: company.excludeCompanies,
    minEmployees: company.scale?.min === null || company.scale?.min === undefined ? "" : String(company.scale.min),
    maxEmployees: company.scale?.max === null || company.scale?.max === undefined ? "" : String(company.scale.max),
    onlyDoubleWeekend: company.weekend === "double",
    latestOffWork: company.latestOffWork === null ? "" : formatClock(company.latestOffWork),
    maxLaborDisputes: company.maxLaborDisputes === null ? "" : String(company.maxLaborDisputes),
    allowUnknown: company.allowUnknown,
    minMatchScore: prefs.scoring.minMatchScore === null ? "" : String(prefs.scoring.minMatchScore),
    secondReview: prefs.scoring.secondReview,
  };
}

/** 表单 → 两个模块的硬筛条件：每次保存都送整份，避免「只送一两个字段」造成状态漂移。 */
function filtersOf(form: PrefForm): { job: JobFilters; company: CompanyFilters } {
  return {
    job: {
      keywords: form.keywords,
      cities: form.cities,
      matchCities: form.matchCities,
      salary: salaryFrom(form.minSalary, form.maxSalary),
      allowUnparsedSalary: form.allowUnparsedSalary,
      allowInternship: form.allowInternship,
      allowOutsourcing: form.allowOutsourcing,
      excludeTitleWords: form.excludeTitleWords,
      excludeJdWords: form.excludeJdWords,
      hrActiveMaxDays: wholeOrNull(form.hrActiveMaxDays),
    },
    company: {
      excludeCompanies: form.excludeCompanies,
      scale: rangeFrom(form.minEmployees, form.maxEmployees),
      weekend: form.onlyDoubleWeekend ? "double" : "any",
      latestOffWork: clockOrNull(form.latestOffWork),
      maxLaborDisputes: wholeOrNull(form.maxLaborDisputes),
      allowUnknown: form.allowUnknown,
    },
  };
}

/**
 * 整份快照：job / company / scoring 一起送。
 *
 * 分区快照（只送改过的那一块）会被自动保存的队列吞掉——400ms 内先后改
 * 「评分」和「企业排除条件」时，队列只留最后一份，前一处永远不落盘。
 */
function draftOf(form: PrefForm): DraftFor {
  return {
    filters: filtersOf(form),
    scoring: {
      minMatchScore: wholeOrNull(form.minMatchScore),
      secondReview: form.secondReview,
    },
  };
}

/**
 * 两个薪资框 → 区间。单边留空 = 那一边不限（只填下限就是「至少这么多」）；
 * 两边都空 = 不限（null）。区间顺序写反时自动交换。
 */
function salaryFrom(min: string, max: string): { min: number | null; max: number | null } | null {
  return rangeFrom(min, max);
}

/** 两个整数框 → 区间（薪资与公司规模共用）；非法输入按「那一边不限」处理。 */
function rangeFrom(
  min: string,
  max: string,
): { min: number | null; max: number | null } | null {
  const low = Number(min.trim());
  const high = Number(max.trim());
  const hasLow = min.trim() !== "" && Number.isFinite(low) && low > 0;
  const hasHigh = max.trim() !== "" && Number.isFinite(high) && high > 0;
  if (!hasLow && !hasHigh) return null;
  if (hasLow && hasHigh) {
    return low <= high ? { min: low, max: high } : { min: high, max: low };
  }
  return hasLow ? { min: low, max: null } : { min: null, max: high };
}

function wholeOrNull(raw: string): number | null {
  const text = raw.trim();
  if (text === "" || !/^\d+$/.test(text)) return null;
  return Number(text);
}

/** `HH:MM` → 分钟数；格式不对返回 null（= 不限，非法输入本身不落盘）。 */
function clockOrNull(raw: string): number | null {
  const text = raw.trim();
  const match = /^(\d{1,2})\s*[:：]\s*(\d{2})$/.exec(text);
  if (match === null) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

/** 分钟数 → `HH:MM`。 */
function formatClock(minutes: number): string {
  const hour = Math.floor(minutes / 60) % 24;
  const minute = minutes % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/**
 * 数字框里正在打「还解析不出数」的内容时先不落盘：
 * 表单里的数字一律存字符串，正则过不了（空串除外）就说明还在输入中途。
 * 空串是合法值（= 不限），允许立即落盘。
 */
function hasInvalidNumber(form: PrefForm): boolean {
  return (
    !isNumberOrBlank(form.minSalary) ||
    !isNumberOrBlank(form.maxSalary) ||
    !isWholeOrBlank(form.hrActiveMaxDays) ||
    !isWholeOrBlank(form.minMatchScore) ||
    !isWholeOrBlank(form.minEmployees) ||
    !isWholeOrBlank(form.maxEmployees) ||
    !isWholeOrBlank(form.maxLaborDisputes) ||
    !isClockOrBlank(form.latestOffWork)
  );
}

/** 允许「25」「25.」「25.5」这类输入中途的形态；没有数字（如「.」）算非法。 */
function isNumberOrBlank(raw: string): boolean {
  const text = raw.trim();
  if (text === "") return true;
  return /^\d*\.?\d*$/.test(text) && /\d/.test(text);
}

function isWholeOrBlank(raw: string): boolean {
  const text = raw.trim();
  return text === "" || /^\d+$/.test(text);
}

/**
 * 时间框：只有空串或完整的 `HH:MM` 才落盘。
 *
 * 输入中途必然出现「19」「19:」「19:3」这些形态，那时一落盘就会把原来的「19:00」
 * 改成「不限」（clockOrNull 解析失败 = null），所以按数字框的规矩只改显示、不落盘。
 */
function isClockOrBlank(raw: string): boolean {
  const text = raw.trim();
  if (text === "") return true;
  return /^\d{1,2}\s*[:：]\s*\d{2}$/.test(text);
}

/**
 * main 回填：把保存后被清洗 / 夹取过的值同步回表单。
 *
 * 逐字段比较「排队时的表单」与「当前表单」：不一致说明用户在这之后又改了这一项，
 * 不回填；一致则采纳 main 的规范化结果（去重后的数组、夹到合法范围的数字）。
 *
 * 只回填会被 main 改写语义的字段：数组（去重 / 截断）、有范围的数字
 * （最低分 0–100、活跃度 0–3650、劳动案件 0–1000）。薪资与公司规模不在这里回填——
 * main 只会在上下限写反时交换两个值，打字中途把两个框互换比暂时不整齐更难用。
 */
function reconcile(current: PrefForm, sent: PrefForm, fresh: PrefForm): PrefForm | null {
  const next: PrefForm = { ...current };
  let changed = false;
  const adopt = <K extends keyof PrefForm>(key: K): void => {
    if (!sameValue(current[key], sent[key])) return;
    if (sameValue(next[key], fresh[key])) return;
    next[key] = fresh[key];
    changed = true;
  };

  for (const key of RECONCILE_KEYS) adopt(key);
  return changed ? next : null;
}

/** 逐字段引用 / 值比较：数组按元素比，字符串与布尔直接比。 */
function sameValue(left: PrefForm[keyof PrefForm], right: PrefForm[keyof PrefForm]): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => item === right[index]);
  }
  return left === right;
}

/** 需要回填的字段：main 会改写这些值（去重 / 截断 / 夹到范围）。 */
const RECONCILE_KEYS: (keyof PrefForm)[] = [
  "allowUnparsedSalary",
  "allowInternship",
  "allowOutsourcing",
  "excludeTitleWords",
  "excludeJdWords",
  "hrActiveMaxDays",
  "matchCities",
  "cities",
  "keywords",
  "excludeCompanies",
  "onlyDoubleWeekend",
  "maxLaborDisputes",
  "allowUnknown",
  "minMatchScore",
  "secondReview",
];
