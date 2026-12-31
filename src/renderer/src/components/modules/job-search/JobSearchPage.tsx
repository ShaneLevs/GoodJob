import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { CircleAlert, Plus, Trash2, X } from "lucide-react";

import type {
  CityProfile,
  CompanyFilters,
  JobFilters,
  JobSearchFilters,
  JobSearchPreferences,
  JobSearchPreferencesDraft,
  JobSearchScoring,
} from "@shared/types";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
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

/** 表单字段 → 偏好里的字段（城市方案按这些 key 判断「哪些项单独设置了」）。 */
type PrefKey = keyof PrefForm;

const PREF_KEYS: readonly PrefKey[] = [
  "minSalary",
  "maxSalary",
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
  "minEmployees",
  "maxEmployees",
  "onlyDoubleWeekend",
  "latestOffWork",
  "maxLaborDisputes",
  "allowUnknown",
  "minMatchScore",
  "secondReview",
];

const SALARY_SCOPE_KEYS: readonly PrefKey[] = ["minSalary", "maxSalary"];
const JOB_SCOPE_KEYS: readonly PrefKey[] = [
  "allowUnparsedSalary",
  "allowInternship",
  "allowOutsourcing",
  "excludeTitleWords",
  "excludeJdWords",
  "hrActiveMaxDays",
];
const COMPANY_SCOPE_KEYS: readonly PrefKey[] = [
  "excludeCompanies",
  "minEmployees",
  "maxEmployees",
  "onlyDoubleWeekend",
  "latestOffWork",
  "maxLaborDisputes",
  "allowUnknown",
];

const JOB_FILTER_FORM_KEYS: Record<keyof JobFilters, readonly PrefKey[]> = {
  keywords: ["keywords"],
  cities: ["cities"],
  matchCities: ["matchCities"],
  salary: ["minSalary", "maxSalary"],
  allowUnparsedSalary: ["allowUnparsedSalary"],
  allowInternship: ["allowInternship"],
  allowOutsourcing: ["allowOutsourcing"],
  excludeTitleWords: ["excludeTitleWords"],
  excludeJdWords: ["excludeJdWords"],
  hrActiveMaxDays: ["hrActiveMaxDays"],
};

const COMPANY_FILTER_FORM_KEYS: Record<keyof CompanyFilters, readonly PrefKey[]> = {
  excludeCompanies: ["excludeCompanies"],
  scale: ["minEmployees", "maxEmployees"],
  weekend: ["onlyDoubleWeekend"],
  latestOffWork: ["latestOffWork"],
  maxLaborDisputes: ["maxLaborDisputes"],
  allowUnknown: ["allowUnknown"],
};

/** 当前正在编辑的方案：`default` 或城市方案的 id。 */
type ScopeId = "default" | string;

/** 自动保存的快照：带上作用域，切换城市方案时旧改动也能落到原来的方案上。 */
interface PrefSnapshot {
  scope: ScopeId;
  form: PrefForm;
  overrides: PrefKey[];
  /** 仅城市方案：适用城市。 */
  cities: string[];
}

/**
 * 「求职偏好」页（P6-C / 城市方案）：硬筛条件与评分开关，工作空间级。
 *
 * 这些条件在**调模型之前**生效：命中就直接跳过评估并在岗位表上写明原因，
 * 不消耗 token。所以每一项都要能解释清楚，用户才知道为什么某个岗位没分。
 *
 * 排除条件分两个分区（对应配置里的 `filters.job` / `filters.company`）：
 * 岗位侧看 JD 与岗位字段，企业侧看公司档案与 JD 里的排班信息。企业侧经常拿不到
 * 数据（JD 不写双休、公司规模为空），所以有一个统一的「数据缺失时放行」开关。
 *
 * **城市方案**：默认方案管所有城市；给杭州 / 南昌加方案后只覆盖改过的字段，
 * 其余继续继承默认。评估时按岗位 Base 地自动匹配（「杭州·余杭」命中「杭州」）。
 *
 * 左栏独立一页（不再塞进设置弹窗）：它跟着工作空间走，属于求职流程的一部分。
 * 没有「保存」按钮：改动停手 400ms 自动落盘（`useAutoSave`），与浏览器设置一致。
 */
export function JobSearchPage({
  focusId = null,
  onFocusConsumed,
}: {
  /** 对话里点击城市方案 ID 后的一次性定位：进入页面并切到该方案。 */
  focusId?: string | null;
  onFocusConsumed?: () => void;
} = {}) {
  const [prefs, setPrefs] = useState<JobSearchPreferences | null>(null);
  const [form, setForm] = useState<PrefForm | null>(null);
  const [scope, setScope] = useState<ScopeId>("default");
  const [overrides, setOverrides] = useState<Set<PrefKey>>(new Set());
  const [profileCities, setProfileCities] = useState<string[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [addingCity, setAddingCity] = useState(false);
  const [newCity, setNewCity] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const formRef = useRef<PrefForm | null>(null);
  formRef.current = form;
  const prefsRef = useRef<JobSearchPreferences | null>(null);
  const scopeRef = useRef<ScopeId>("default");
  const overridesRef = useRef<Set<PrefKey>>(new Set());
  const profileCitiesRef = useRef<string[]>([]);
  /** 最近一次由本页保存（或从 main 拿到的初始值）的偏好，用来识别「自己的写入回声」。 */
  const seenRef = useRef<string>("");
  /** 用户正在改、还没落盘时收到的外部改动：等这次保存完再回填，避免吞掉用户的输入。 */
  const deferredRef = useRef<JobSearchPreferences | null>(null);

  const applyScopeState = useCallback((next: JobSearchPreferences, nextScope: ScopeId): void => {
    scopeRef.current = nextScope;
    setScope(nextScope);

    if (nextScope === "default") {
      const fresh = formFrom(next);
      const empty = new Set<PrefKey>();
      formRef.current = fresh;
      setForm(fresh);
      overridesRef.current = empty;
      setOverrides(empty);
      profileCitiesRef.current = [];
      setProfileCities([]);
      return;
    }

    const profile = next.cityProfiles.find((item) => item.id === nextScope) ?? null;
    if (profile === null) {
      // 方案被删 / 被改了城市名：退回默认，避免停在一个不存在的方案上。
      applyScopeState(next, "default");
      return;
    }

    const fresh = formForCity(next, profile);
    const keys = overrideKeysOf(profile);
    const cities = [...profile.cities];
    formRef.current = fresh;
    setForm(fresh);
    overridesRef.current = keys;
    setOverrides(keys);
    profileCitiesRef.current = cities;
    setProfileCities(cities);
  }, []);

  const adopt = useCallback(
    (next: JobSearchPreferences): void => {
      seenRef.current = JSON.stringify(next);
      prefsRef.current = next;
      setPrefs(next);
      applyScopeState(next, scopeRef.current);
    },
    [applyScopeState],
  );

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
   * 落盘：`snapshot` 自带作用域，切换城市方案后才 resolve 的旧保存也只落到原方案。
   *
   * `snapshot` 是排队时的表单，用来判断「用户在这之后有没有继续改这一项」——
   * 改过就不回填，免得把正在输入的内容吃掉。
   */
  const save = useCallback(
    async (snapshot: PrefSnapshot): Promise<void> => {
      const current = prefsRef.current;
      if (current === null) return;

      const next = await window.goodjob.jobSearch.save(draftForSnapshot(current, snapshot));
      seenRef.current = JSON.stringify(next);
      prefsRef.current = next;
      setPrefs(next);

      if (scopeRef.current !== snapshot.scope) {
        // 保存期间用户切到了别的方案：不覆盖当前表单。
        // 但如果当前停在一个城市方案上，它的「继承值」可能刚随着默认方案变了：
        // 用新的生效值刷新未覆盖的字段，同时保留本地已有的覆盖 / 未落盘改动。
        const currentForm = formRef.current;
        if (scopeRef.current !== "default") {
          const after = next.cityProfiles.find((item) => item.id === scopeRef.current);
          if (after !== undefined && currentForm !== null) {
            const refreshed = copyValues(
              formForCity(next, after),
              currentForm,
              overridesRef.current,
            );
            if (!sameForm(currentForm, refreshed)) {
              formRef.current = refreshed;
              setForm(refreshed);
            }
          }
        } else if (currentForm !== null && snapshot.scope !== "default") {
          // 城市方案保存会顺带把城市加进全局清单：用户这时切回了默认方案，
          // 只要他没在改这一项，就把默认表单里的城市补到最新。
          if (sameList(currentForm.cities, current.filters.job.cities)) {
            const cities = [...next.filters.job.cities];
            if (!sameList(currentForm.cities, cities)) {
              const refreshed = { ...currentForm, cities };
              formRef.current = refreshed;
              setForm(refreshed);
            }
          }
        }
        const deferred = deferredRef.current;
        deferredRef.current = null;
        if (deferred !== null && JSON.stringify(deferred) !== JSON.stringify(next)) adopt(deferred);
        return;
      }

      if (snapshot.scope === "default") {
        const currentForm = formRef.current;
        if (currentForm !== null) {
          const patched = reconcile(currentForm, snapshot.form, formFrom(next));
          if (patched !== null) {
            formRef.current = patched;
            setForm(patched);
          }
        }
      } else {
        const profile = next.cityProfiles.find((item) => item.id === snapshot.scope) ?? null;
        if (profile === null) {
          applyScopeState(next, "default");
        } else {
          const currentForm = formRef.current;
          const untouched =
            currentForm !== null &&
            sameForm(currentForm, snapshot.form) &&
            sameList(profileCitiesRef.current, snapshot.cities);

          if (currentForm !== null) {
            const patched = reconcile(currentForm, snapshot.form, formForCity(next, profile));
            if (patched !== null) {
              formRef.current = patched;
              setForm(patched);
            }
          }
          // 只有「保存期间没再改过」才采纳 main 归一化后的覆盖集合与城市，
          // 否则会把用户刚加的覆盖项 / 刚删的城市又顶回去。
          if (untouched) {
            const keys = overrideKeysOf(profile);
            const cities = [...profile.cities];
            overridesRef.current = keys;
            setOverrides(keys);
            profileCitiesRef.current = cities;
            setProfileCities(cities);
          }
        }
      }

      // 保存期间 Agent / 别的界面改过偏好：现在把它的结果补回来（本页的改动已经落盘）。
      const deferred = deferredRef.current;
      deferredRef.current = null;
      if (deferred !== null && JSON.stringify(deferred) !== JSON.stringify(next)) adopt(deferred);
    },
    [adopt, applyScopeState],
  );

  const autosave = useAutoSave<PrefSnapshot>(save);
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

  const selectScope = useCallback(
    (nextScope: ScopeId): void => {
      // 先让旧方案还压着的改动落盘，避免切走后队列里只剩新方案的表单。
      void autosave.flush();
      const current = prefsRef.current;
      if (current === null) return;
      applyScopeState(current, nextScope);
    },
    [applyScopeState, autosave],
  );

  // 从对话里的记录 ID 跳过来：等偏好加载完后切到对应城市方案。
  useEffect(() => {
    if (focusId === null || prefs === null) return;
    onFocusConsumed?.();
    if (prefs.cityProfiles.some((profile) => profile.id === focusId)) {
      selectScope(focusId);
    }
  }, [focusId, prefs, onFocusConsumed, selectScope]);

  /** 城市方案的保存：只送覆盖项 + 适用城市，其余字段由 main 沿用默认。 */
  const scheduleCity = useCallback(
    (nextForm: PrefForm, nextOverrides: Set<PrefKey>): void => {
      if (scopeRef.current === "default") return;
      const cities = profileCitiesRef.current;
      if (cities.length === 0) return;
      if (hasInvalidNumber(nextForm)) return;
      autosave.schedule({
        scope: scopeRef.current,
        form: nextForm,
        overrides: [...nextOverrides],
        cities: [...cities],
      });
    },
    [autosave],
  );

  /**
   * 改表单并排队保存：先落显示，再判断数字框是否还在输入中途——非法时只改显示，不落盘。
   * 默认方案送整份表单；城市方案只把「改过的字段」加成覆盖项。
   */
  const update = (apply: (prev: PrefForm) => PrefForm): void => {
    const prev = formRef.current;
    if (prev === null) return;
    const next = apply(prev);
    formRef.current = next;
    setForm(next);
    if (hasInvalidNumber(next)) return;

    if (scopeRef.current === "default") {
      autosave.schedule({ scope: "default", form: next, overrides: [], cities: [] });
      return;
    }

    const changed = changedKeys(prev, next);
    if (changed.length === 0) return;
    const nextOverrides = new Set(overridesRef.current);
    for (const key of changed) nextOverrides.add(key);
    overridesRef.current = nextOverrides;
    setOverrides(nextOverrides);
    scheduleCity(next, nextOverrides);
  };

  /** 城市方案的「适用城市」改动：同样走自动保存，并顺手把城市加进全局城市清单。 */
  const updateProfileCities = (values: string[]): void => {
    profileCitiesRef.current = values;
    setProfileCities(values);
    const currentForm = formRef.current;
    if (currentForm === null || values.length === 0) return;
    scheduleCity(currentForm, overridesRef.current);
  };

  /** 把某个分区恢复成继承默认（只对城市方案生效）。 */
  const resetSection = (keys: readonly PrefKey[]): void => {
    if (scopeRef.current === "default") return;
    const currentForm = formRef.current;
    const current = prefsRef.current;
    if (currentForm === null || current === null) return;

    const nextOverrides = new Set(overridesRef.current);
    for (const key of keys) nextOverrides.delete(key);
    const nextForm = copyValues(formFrom(current), currentForm, nextOverrides);
    formRef.current = nextForm;
    setForm(nextForm);
    overridesRef.current = nextOverrides;
    setOverrides(nextOverrides);
    scheduleCity(nextForm, nextOverrides);
  };

  /** 底部「最晚下班」失焦时回到磁盘上的有效值（城市方案读覆盖值，读不到再读默认）。 */
  const savedLatestOffWork = (): number | null => {
    const current = prefsRef.current;
    if (current === null) return null;
    if (scopeRef.current === "default") return current.filters.company.latestOffWork;
    const profile = current.cityProfiles.find((item) => item.id === scopeRef.current);
    const value = profile?.company.latestOffWork;
    return value === undefined ? current.filters.company.latestOffWork : value;
  };

  const addCityProfile = async (): Promise<void> => {
    const current = prefsRef.current;
    const name = newCity.trim();
    if (current === null || name === "") return;
    setActionError(null);

    const existing = current.cityProfiles.find((profile) =>
      profile.cities.some((city) => normalizeCity(city) === normalizeCity(name)),
    );
    if (existing !== undefined) {
      setAddingCity(false);
      setNewCity("");
      selectScope(existing.id);
      return;
    }

    try {
      const next = await window.goodjob.jobSearch.save({
        filters: { job: { cities: mergeCities(current.filters.job.cities, [name]) } },
        cityProfiles: [...current.cityProfiles, { cities: [name], job: {}, company: {} }],
      });
      seenRef.current = JSON.stringify(next);
      prefsRef.current = next;
      setPrefs(next);
      setAddingCity(false);
      setNewCity("");
      const created = next.cityProfiles.find((profile) =>
        profile.cities.some((city) => normalizeCity(city) === normalizeCity(name)),
      );
      if (created !== undefined) selectScope(created.id);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const deleteCurrentProfile = async (): Promise<void> => {
    const current = prefsRef.current;
    if (current === null || scopeRef.current === "default") return;
    setActionError(null);
    try {
      const next = await window.goodjob.jobSearch.save({
        cityProfiles: current.cityProfiles.filter((profile) => profile.id !== scopeRef.current),
      });
      seenRef.current = JSON.stringify(next);
      prefsRef.current = next;
      setPrefs(next);
      setConfirmDelete(false);
      selectScope("default");
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  if (loadError !== null) {
    return (
      <div className="flex h-full flex-col overflow-hidden rounded-xl bg-card shadow-sm">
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
      <div className="flex h-full flex-col overflow-hidden rounded-xl bg-card shadow-sm">
        <PageHeader />
        <div className="min-h-0 flex-1 overflow-y-auto border-t p-6">
          <p className="text-sm text-muted-foreground">正在读取求职偏好…</p>
        </div>
      </div>
    );
  }

  const cityScope = scope !== "default";
  const activeProfile = cityScope
    ? prefs.cityProfiles.find((item) => item.id === scope) ?? null
    : null;
  const countOf = (keys: readonly PrefKey[]): number =>
    cityScope ? keys.filter((key) => overrides.has(key)).length : 0;
  const error = actionError ?? autosave.error;

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-xl bg-card shadow-sm">
      <PageHeader />

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-6">
          {error !== null && (
            <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 break-words">{error}</span>
            </div>
          )}

          <section className="flex flex-col gap-3 rounded-lg border p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <Label className="text-sm font-medium">偏好方案</Label>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  默认方案管所有城市；给某个城市加方案后，只覆盖你改过的项，其余继续跟随默认。
                  岗位按 Base 地自动匹配（「杭州·余杭」命中「杭州」），没配的城市用默认方案。
                </p>
              </div>
              {!addingCity && (
                <Button
                  variant="outline"
                  size="sm"
                  className="shrink-0"
                  onClick={() => {
                    setAddingCity(true);
                    setActionError(null);
                  }}
                >
                  <Plus />
                  添加城市
                </Button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <ScopeButton active={!cityScope} onClick={() => selectScope("default")}>
                默认方案
              </ScopeButton>
              {prefs.cityProfiles.map((profile) => {
                const count = countOverrides(profile);
                return (
                  <ScopeButton
                    key={profile.id}
                    active={scope === profile.id}
                    onClick={() => selectScope(profile.id)}
                  >
                    {profile.cities.join(" / ")}
                    {count > 0 && (
                      <span
                        className="size-1.5 rounded-full bg-amber-500"
                        title={`${count} 项与默认不同`}
                      />
                    )}
                  </ScopeButton>
                );
              })}
            </div>

            {addingCity && (
              <div className="flex items-center gap-1.5">
                <Input
                  autoFocus
                  value={newCity}
                  placeholder="城市名，如：南昌"
                  onChange={(event) => setNewCity(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void addCityProfile();
                    }
                    if (event.key === "Escape") {
                      setAddingCity(false);
                      setNewCity("");
                    }
                  }}
                />
                <Button size="sm" onClick={() => void addCityProfile()}>
                  添加
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setAddingCity(false);
                    setNewCity("");
                  }}
                >
                  取消
                </Button>
              </div>
            )}

            {cityScope && activeProfile !== null && (
              <div className="flex flex-col gap-3 rounded-lg bg-muted/40 p-3">
                <TagList
                  id="pref-profile-cities"
                  label="适用城市（岗位 Base 地包含任一即套用）"
                  placeholder="如：杭州，回车添加"
                  values={profileCities}
                  onChange={updateProfileCities}
                />
                {profileCities.length === 0 && (
                  <p className="text-xs text-destructive">至少填一个城市，否则这个方案不会生效。</p>
                )}
                <div className="flex justify-end">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-destructive hover:text-destructive"
                    onClick={() => setConfirmDelete(true)}
                  >
                    <Trash2 />
                    删除这个方案
                  </Button>
                </div>
              </div>
            )}
          </section>

          <section className="flex flex-col gap-4 rounded-lg border p-4">
            <SectionHeader
              title="薪资期望（月薪，单位 K）"
              description="岗位上限低于期望下限、或岗位下限高于期望上限 1.5 倍的，会被跳过。日薪 / 周薪 / 时薪无法与月薪比较，按「无法解析」处理。只填一边时，另一边不设限。"
              count={countOf(SALARY_SCOPE_KEYS)}
              onReset={() => resetSection(SALARY_SCOPE_KEYS)}
            />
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

          <section className="flex flex-col gap-4 rounded-lg border p-4">
            <SectionHeader
              title="岗位排除条件"
              description="只看岗位本身：类型、标题 / JD 里的词、招聘者活跃度、Base 地。这部分全部用岗位记录里的字段判断，数据都在。"
              count={countOf(JOB_SCOPE_KEYS)}
              onReset={() => resetSection(JOB_SCOPE_KEYS)}
            />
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
            {cityScope ? (
              <p className="text-xs leading-relaxed text-muted-foreground">
                「Base 城市 / 只看这些城市」是全局范围，在「默认方案」里改；城市方案只管这个城市的过滤差异。
              </p>
            ) : (
              <>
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
              </>
            )}
          </section>

          <section className="flex flex-col gap-4 rounded-lg border p-4">
            <SectionHeader
              title="企业排除条件"
              description="看公司档案与 JD 里的公司信息：规模来自公司档案，双休与上下班时间只能从 JD 文字里识别，劳动争议来自公司司法风险调研。识别不到的统一由最后那个开关决定。"
              count={countOf(COMPANY_SCOPE_KEYS)}
              onReset={() => resetSection(COMPANY_SCOPE_KEYS)}
            />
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
                  const saved = savedLatestOffWork();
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

          <section className="flex flex-col gap-4 rounded-lg border p-4">
            <SectionHeader
              title="搜索关键词"
              description="不会触发自动搜索。关键词会在生成招呼语与自我介绍时作为关注点带给模型。"
              count={countOf(["keywords"])}
              onReset={() => resetSection(["keywords"])}
            />
            <TagList
              id="pref-keywords"
              label="关键词"
              placeholder="如：TypeScript、支付，回车添加"
              values={form.keywords}
              onChange={(values) => update((prev) => ({ ...prev, keywords: values }))}
            />
          </section>

          {!cityScope && (
            <section className="flex flex-col gap-4 rounded-lg border p-4">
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
          )}

          <p className="pb-2 text-xs text-muted-foreground">
            留空的条件不参与判断；改动会自动保存。「匿名公司」是内置规则，不随这里关闭。
            {cityScope && " 评分（最低匹配分 / 二次复核）是全局设置，在「默认方案」里改。"}
          </p>
        </div>
      </div>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除这个城市方案？</AlertDialogTitle>
            <AlertDialogDescription>
              只会删掉这个城市的覆盖规则，岗位和简历数据不受影响；这些城市的岗位会重新走默认方案。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void deleteCurrentProfile()}>
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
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
        默认方案管所有城市，城市方案只覆盖你改过的项；岗位按 Base 地自动匹配。
        这是 Agent 可以直接编辑的独立配置文件：在对话里说「杭州必须 500 人以上」这类要求，
        它改的就是这里，改动会实时出现在本页。
      </p>
    </div>
  );
}

/** 分区标题：城市方案里带「本城市单独设置」与「恢复默认」。 */
function SectionHeader({
  title,
  description,
  count,
  onReset,
}: {
  title: string;
  description: string;
  count: number;
  onReset: () => void;
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <Label className="text-sm font-medium">{title}</Label>
          {count > 0 && (
            <span className="rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-normal text-amber-700 dark:text-amber-400">
              本城市单独设置
            </span>
          )}
        </div>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>
      </div>
      {count > 0 && (
        <Button variant="ghost" size="sm" className="shrink-0" onClick={onReset}>
          恢复默认
        </Button>
      )}
    </div>
  );
}

/** 城市方案页签：默认方案 / 杭州 / 南昌 … */
function ScopeButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex h-7 items-center gap-1 rounded-full border px-3 text-xs transition-colors",
        active
          ? "border-foreground/20 bg-foreground/[0.07] text-foreground"
          : "border-border text-muted-foreground hover:bg-muted hover:text-foreground",
      )}
    >
      {children}
    </button>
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

/* ———————————————————————— 表单 ↔ 配置 ———————————————————————— */

function formFrom(prefs: JobSearchPreferences): PrefForm {
  return formFromFilters(prefs.filters, prefs.scoring);
}

/** 城市方案：把默认方案与该城市的覆盖项合并后再映射成表单（显示的是「实际生效值」）。 */
function formForCity(prefs: JobSearchPreferences, profile: CityProfile): PrefForm {
  return formFromFilters(
    {
      job: { ...prefs.filters.job, ...profile.job },
      company: { ...prefs.filters.company, ...profile.company },
    },
    prefs.scoring,
  );
}

function formFromFilters(filters: JobSearchFilters, scoring: JobSearchScoring): PrefForm {
  const { job, company } = filters;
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
    minEmployees:
      company.scale?.min === null || company.scale?.min === undefined
        ? ""
        : String(company.scale.min),
    maxEmployees:
      company.scale?.max === null || company.scale?.max === undefined
        ? ""
        : String(company.scale.max),
    onlyDoubleWeekend: company.weekend === "double",
    latestOffWork: company.latestOffWork === null ? "" : formatClock(company.latestOffWork),
    maxLaborDisputes: company.maxLaborDisputes === null ? "" : String(company.maxLaborDisputes),
    allowUnknown: company.allowUnknown,
    minMatchScore: scoring.minMatchScore === null ? "" : String(scoring.minMatchScore),
    secondReview: scoring.secondReview,
  };
}

/** 从城市方案里读出「哪些表单字段是单独设置的」。 */
function overrideKeysOf(profile: CityProfile): Set<PrefKey> {
  const keys = new Set<PrefKey>();
  for (const key of Object.keys(profile.job) as (keyof JobFilters)[]) {
    for (const formKey of JOB_FILTER_FORM_KEYS[key] ?? []) keys.add(formKey);
  }
  for (const key of Object.keys(profile.company) as (keyof CompanyFilters)[]) {
    for (const formKey of COMPANY_FILTER_FORM_KEYS[key] ?? []) keys.add(formKey);
  }
  return keys;
}

function countOverrides(profile: CityProfile): number {
  return overrideKeysOf(profile).size;
}

/** 表单 → 两个模块的硬筛条件：默认方案每次保存都送整份，避免「只送一两个字段」造成状态漂移。 */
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

function scoringOf(form: PrefForm): JobSearchScoring {
  return {
    minMatchScore: wholeOrNull(form.minMatchScore),
    secondReview: form.secondReview,
  };
}

/**
 * 保存快照 → 保存入参。
 *
 * 默认方案送整份 filters / scoring；城市方案只送覆盖项（没改的字段不写，继续继承默认），
 * 同时把城市补进全局城市清单（只存，不改变「只看这些城市」的开关）。
 */
function draftForSnapshot(
  current: JobSearchPreferences,
  snapshot: PrefSnapshot,
): DraftFor {
  if (snapshot.scope === "default") {
    return { filters: filtersOf(snapshot.form), scoring: scoringOf(snapshot.form) };
  }

  const cities = mergeCities(current.filters.job.cities, snapshot.cities);
  const profile = current.cityProfiles.find((item) => item.id === snapshot.scope);
  if (profile === undefined) {
    return { filters: { job: { cities } }, cityProfiles: current.cityProfiles };
  }

  const overrides = new Set(snapshot.overrides);
  const has = (key: PrefKey): boolean => overrides.has(key);
  const job: Partial<JobFilters> = {};
  if (has("minSalary") || has("maxSalary")) job.salary = salaryFrom(snapshot.form.minSalary, snapshot.form.maxSalary);
  if (has("allowUnparsedSalary")) job.allowUnparsedSalary = snapshot.form.allowUnparsedSalary;
  if (has("allowInternship")) job.allowInternship = snapshot.form.allowInternship;
  if (has("allowOutsourcing")) job.allowOutsourcing = snapshot.form.allowOutsourcing;
  if (has("excludeTitleWords")) job.excludeTitleWords = snapshot.form.excludeTitleWords;
  if (has("excludeJdWords")) job.excludeJdWords = snapshot.form.excludeJdWords;
  if (has("hrActiveMaxDays")) job.hrActiveMaxDays = wholeOrNull(snapshot.form.hrActiveMaxDays);
  if (has("keywords")) job.keywords = snapshot.form.keywords;

  const company: Partial<CompanyFilters> = {};
  if (has("excludeCompanies")) company.excludeCompanies = snapshot.form.excludeCompanies;
  if (has("minEmployees") || has("maxEmployees")) {
    company.scale = rangeFrom(snapshot.form.minEmployees, snapshot.form.maxEmployees);
  }
  if (has("onlyDoubleWeekend")) company.weekend = snapshot.form.onlyDoubleWeekend ? "double" : "any";
  if (has("latestOffWork")) company.latestOffWork = clockOrNull(snapshot.form.latestOffWork);
  if (has("maxLaborDisputes")) company.maxLaborDisputes = wholeOrNull(snapshot.form.maxLaborDisputes);
  if (has("allowUnknown")) company.allowUnknown = snapshot.form.allowUnknown;

  return {
    filters: { job: { cities } },
    cityProfiles: current.cityProfiles.map((item) =>
      item.id === snapshot.scope
        ? {
            id: item.id,
            cities: snapshot.cities.length > 0 ? snapshot.cities : item.cities,
            job,
            company,
          }
        : item,
    ),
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
    assignPref(next, key, fresh[key]);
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

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

function sameForm(left: PrefForm, right: PrefForm): boolean {
  return PREF_KEYS.every((key) => sameValue(left[key], right[key]));
}

function changedKeys(prev: PrefForm, next: PrefForm): PrefKey[] {
  return PREF_KEYS.filter((key) => !sameValue(prev[key], next[key]));
}

/** 把 source 里的指定字段抄到 target 上（用于「恢复默认」时保留其它覆盖项）。 */
function copyValues(target: PrefForm, source: PrefForm, keys: Iterable<PrefKey>): PrefForm {
  const next: PrefForm = { ...target };
  for (const key of keys) assignPref(next, key, source[key]);
  return next;
}

function assignPref<K extends PrefKey>(target: PrefForm, key: K, value: PrefForm[K]): void {
  target[key] = value;
}

/** 城市名归一化：与 main 的匹配口径保持一致（大小写 / 空白 / 末尾「市」不敏感）。 */
function normalizeCity(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\u3000]+/g, "")
    .replace(/市$/u, "");
}

/** 合并城市清单：按 main 的归一化口径去重（大小写 / 空白 / 末尾「市」），保留先出现的写法。 */
function mergeCities(current: readonly string[], extra: readonly string[]): string[] {
  const seen = new Set(current.map((city) => normalizeCity(city)));
  const out = [...current];
  for (const city of extra) {
    const value = city.trim();
    const key = normalizeCity(value);
    if (key === "" || seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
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
