/**
 * WebMCP 适配器（spec 0001 实现决策 1，调研 §1.2/§3.1）：document.modelContext
 * 适配——本文件收敛全部浏览器细节（'modelContext' in document 检测、
 * registerTool/unregisterTool 映射、AbortController 生命周期、返回标准化）。
 * Chrome/Edge OT 或 flag 环境生效；Firefox/Safari 未来原生实现同 API 时本
 * 适配器直接生效，其他通道（扩展桥等）另写适配器文件。
 */
import type { AgentBridgeAdapter, ToolDescriptor } from '../types'

/** 本适配器消费的 modelContext 最小面（超出契约的字段不强求） */
interface ModelContextLike {
    registerTool(tool: Record<string, unknown>, options?: { signal?: AbortSignal }): unknown
    /** 半实现表面可缺席（真 Chrome flag 环境实测），缺席时 stop 降级为仅 abort */
    unregisterTool?(name: string): void
}

/**
 * 特性检测（调研 §3.3 决定 3）：'modelContext' in document。Node（无 document）
 * 与不支持浏览器同落 null。形状检测只要求 registerTool 为函数：2026-11-24 真
 * Chrome flag 环境实测为半实现表面——registerTool 可用、unregisterTool 为
 * undefined，注册时已传 lifecycle.signal，浏览器按信号撤工具；若把
 * unregisterTool 缺席判为不支持，主目标环境会静默零注册（票 0006 实测缺陷）。
 */
function modelContextOf(): ModelContextLike | null {
    if (typeof document !== 'object' || document === null) return null
    if (!('modelContext' in document)) return null
    const candidate = (document as { modelContext?: unknown }).modelContext
    if (typeof candidate !== 'object' || candidate === null) return null
    const face = candidate as Partial<ModelContextLike>
    if (typeof face.registerTool !== 'function') return null
    return candidate as ModelContextLike
}

/**
 * 构造 WebMCP 适配器。start：一次 AbortController 管整批生命周期，逐工具
 * registerTool（统一契约 → WebMCP 形状恒等映射：name/description/inputSchema/
 * annotations 直传，execute 入参 {signal} 从浏览器 extra 取、缺省落注册
 * 信号）；stop：unregisterTool 在场时逐名注销 + abort（双保险），缺席时仅
 * abort（浏览器按注册信号撤工具），幂等。
 */
export function createWebMcpAdapter(): AgentBridgeAdapter {
    let controller: AbortController | null = null
    let registeredNames: readonly string[] = []

    return {
        id: 'webmcp',

        isSupported(): boolean {
            return modelContextOf() !== null
        },

        async start(tools: readonly ToolDescriptor[]): Promise<void> {
            const modelContext = modelContextOf()
            if (modelContext === null) {
                throw new Error('WebMCP modelContext 不可用：isSupported 通过但取用失败（环境竞态）')
            }
            const lifecycle = new AbortController()
            controller = lifecycle
            registeredNames = []
            for (const tool of tools) {
                modelContext.registerTool(
                    {
                        name: tool.name,
                        description: tool.description,
                        inputSchema: tool.inputSchema,
                        annotations: { ...tool.annotations },
                        execute: (input: unknown, extra?: { signal?: AbortSignal }) =>
                            tool.execute((input ?? {}) as Record<string, unknown>, {
                                signal: extra?.signal ?? lifecycle.signal,
                            }),
                    },
                    { signal: lifecycle.signal },
                )
                registeredNames = [...registeredNames, tool.name]
            }
        },

        async stop(): Promise<void> {
            const modelContext = modelContextOf()
            if (modelContext !== null) {
                for (const name of registeredNames) {
                    modelContext.unregisterTool?.(name)
                }
            }
            // 两分支都执行：逐名注销后 abort 兜底；unregisterTool 缺席（半实现
            // 表面）时 abort 是唯一撤注册途径——注册信号 aborted 即浏览器撤工具。
            controller?.abort()
            controller = null
            registeredNames = []
        },
    }
}
