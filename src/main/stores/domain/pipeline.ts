import fs from "node:fs";

import type { PipelineConfig, PipelineDraft, PipelineStage } from "@shared/types";

import { writeJsonFile, type WorkspacePaths } from "../../workspace/paths";
import { isRecord, str } from "../json-collection";

/* ————————————————————————— 投递状态流水线 ————————————————————————— */

/**
 * 投递状态流水线（`pipeline.json`）：有序阶段 + 终态标记，工作空间级。
 * 保存时校验：至少一个阶段、阶段名唯一非空、至少一个终态。
 */
export class PipelineStore {
  private workspace: WorkspacePaths;
  private doc: PipelineConfig;

  constructor(
    workspace: WorkspacePaths,
    private readonly onChange?: () => void,
  ) {
    this.workspace = workspace;
    this.doc = this.read();
  }

  useWorkspace(workspace: WorkspacePaths): void {
    this.workspace = workspace;
    this.doc = this.read();
  }

  get(): PipelineConfig {
    return this.doc;
  }

  stageNames(): string[] {
    return this.doc.stages.map((stage) => stage.name);
  }

  save(draft: PipelineDraft): PipelineConfig {
    this.doc = normalizePipeline(draft);
    writeJsonFile(this.file(), this.doc);
    try {
      this.onChange?.();
    } catch {
      // 广播失败不影响这次写入本身。
    }
    return this.doc;
  }

  private file(): string {
    return this.workspace.pipeline;
  }

  private read(): PipelineConfig {
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(this.file(), "utf8"));
      if (!isRecord(raw) || !Array.isArray(raw.stages)) return defaultPipeline();
      const normalized = normalizePipeline({ stages: raw.stages });
      const migrated = migrateLegacyInterviewStages(normalized);
      if (migrated !== normalized) {
        // 旧版默认「面试中」自动升级为一面 / 二面 / 终面，并落盘避免每次启动重复迁移。
        try {
          writeJsonFile(this.file(), migrated);
        } catch {
          // 写入失败仍返回迁移后的内存配置；下次启动会重试。
        }
        return migrated;
      }
      return normalized;
    } catch {
      // 文件还没有 / 坏了：给默认流水线，等用户在设置区改（不主动落盘覆盖）。
      return defaultPipeline();
    }
  }
}

function defaultPipeline(): PipelineConfig {
  return {
    stages: [
      { name: "已投递", final: false },
      { name: "简历通过", final: false },
      { name: "笔试", final: false },
      { name: "一面", final: false },
      { name: "二面", final: false },
      { name: "终面", final: false },
      { name: "Offer", final: true },
      { name: "未通过", final: true },
    ],
  };
}

/**
 * 旧版默认流水线里笼统的「面试中」升级为一面 / 二面 / 终面：
 * 仅当当前流水线仍有「面试中」且还没有任何一个新版面试阶段时替换，已有自定义的
 * 一面 / 二面 / 终面原样保留。
 */
export function migrateLegacyInterviewStages(config: PipelineConfig): PipelineConfig {
  const hasLegacy = config.stages.some((stage) => stage.name === "面试中");
  if (!hasLegacy) return config;
  const hasNew = config.stages.some(
    (stage) => stage.name === "一面" || stage.name === "二面" || stage.name === "终面",
  );
  if (hasNew) return config;
  const stages: PipelineStage[] = [];
  for (const stage of config.stages) {
    if (stage.name === "面试中") {
      stages.push(
        { name: "一面", final: false },
        { name: "二面", final: false },
        { name: "终面", final: false },
      );
      continue;
    }
    stages.push(stage);
  }
  return { stages };
}

/** 校验 + 清洗：阶段名去空格、唯一、非空；至少一个终态。不合法直接抛错。 */
function normalizePipeline(draft: { stages?: unknown[] }): PipelineConfig {
  const stages: PipelineStage[] = [];
  const seen = new Set<string>();
  for (const raw of draft.stages ?? []) {
    if (!isRecord(raw)) continue;
    const name = str(raw.name).trim();
    if (name === "") throw new Error("阶段名不能为空。");
    if (seen.has(name)) throw new Error(`阶段名重复：「${name}」。`);
    seen.add(name);
    stages.push({ name, final: raw.final === true });
  }
  if (stages.length === 0) throw new Error("流水线至少要有一个阶段。");
  if (!stages.some((stage) => stage.final)) {
    throw new Error("流水线至少要有一个终态（如「Offer」或「未通过」）。");
  }
  return { stages };
}
