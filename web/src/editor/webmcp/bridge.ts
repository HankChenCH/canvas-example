/**
 * AgentToolBridge（spec 0001 实现决策 1，调研 §3.1/§3.3）：适配器编排——
 * 特性检测（首个 supported 即激活）、一次性整批注册（任一失败整批回滚）、
 * 生命周期（stop 注销 + 摘除 docVersion 镜像）、结果与调用的守卫标准化
 * （schema 宽松校验在桥统一执行，不符不进 execute）。
 *
 * docVersion 镜像：宿主安装的 canvas-editor 发布版尚无内核 docVersion 字段
 * （内核计数已随票 0001 落 canvas-web，待依赖升版），桥经 store doc 通知
 * 镜像计数——内核对已提交事务/undo/redo/openDocument 恰好各广播一次 doc
 * 通知、零变更事务不广播，与内核计数语义恒等。
 */
import type { EditorSession } from '@hankchen/canvas-editor'

import { buildToolDescriptors } from './registry'
import type {
    AgentBridgeAdapter,
    AgentToolsHandle,
    DocVersionTracker,
    JsonSchema,
    ToolDescriptor,
    ToolSurfaceDeps,
} from './types'

/** 值的人类可读类型名（错误描述里的"收到 X"） */
function describeValue(value: unknown): string {
    if (value === null) return 'null'
    if (Array.isArray(value)) return 'array'
    return typeof value
}

/** 期望参数面的一行描述（可自纠错误里点名"本工具要什么"） */
function describeParameters(schema: JsonSchema): string {
    const entries = Object.entries(schema.properties ?? {})
    if (entries.length === 0) return '本工具无参数'
    return entries
        .map(([name, prop]) => `${name}(${prop.type ?? 'any'}${prop.enum ? `: ${prop.enum.join(' | ')}` : ''})`)
        .join(', ')
}

/** 声明类型匹配（宽松：未声明类型不校验；array 即数组、object 非数组非 null） */
function matchesDeclaredType(value: unknown, prop: { type?: string }): boolean {
    if (prop.type === undefined) return true
    switch (prop.type) {
        case 'string':
            return typeof value === 'string'
        case 'number':
            return typeof value === 'number'
        case 'boolean':
            return typeof value === 'boolean'
        case 'array':
            return Array.isArray(value)
        case 'object':
            return typeof value === 'object' && value !== null && !Array.isArray(value)
        default:
            return true
    }
}

/**
 * 调用入参对 inputSchema 的宽松校验（spec 实现决策 5「schema 宽松校验 + 代码
 * 严格校验」的宽松侧）：通过返回 null，不通过返回可自纠错误描述——点名参数、
 * 期望类型/枚举、附完整 schema。未声明键宽容放行（前向兼容），显式 undefined
 * 视同缺参。代码严格校验属各工具 execute 内的领域校验（round 1 写工具面）。
 */
export function validateToolArgs(args: unknown, schema: JsonSchema): string | null {
    if (typeof args !== 'object' || args === null || Array.isArray(args)) {
        return `参数必须是 JSON 对象（object），收到 ${describeValue(args)}。期望 inputSchema：${JSON.stringify(schema)}`
    }
    const record = args as Record<string, unknown>
    for (const key of schema.required ?? []) {
        if (record[key] === undefined) {
            return `缺少必填参数 "${key}"。本工具参数：${describeParameters(schema)}`
        }
    }
    for (const [key, value] of Object.entries(record)) {
        if (value === undefined) continue
        const prop = schema.properties?.[key]
        if (prop === undefined) continue
        if (!matchesDeclaredType(value, prop)) {
            const expected = `${key} 应为 ${prop.type ?? 'any'}${prop.enum ? `（枚举：${prop.enum.join(' | ')}）` : ''}${prop.description ? `——${prop.description}` : ''}`
            return `参数 ${expected}，收到 ${describeValue(value)}。期望 inputSchema：${JSON.stringify(schema)}`
        }
        if (prop.enum !== undefined && !prop.enum.includes(value as string)) {
            return `参数 ${key} 应为 ${prop.enum.join(' | ')} 之一，收到 ${String(value)}。期望 inputSchema：${JSON.stringify(schema)}`
        }
    }
    return null
}

/** schema 守卫包装：不符 inputSchema 的调用在 execute 前被拒、返回可自纠描述 */
function guardTool(tool: ToolDescriptor): ToolDescriptor {
    return {
        ...tool,
        execute: async (args, ctx) => {
            const rejection = validateToolArgs(args, tool.inputSchema)
            if (rejection !== null) {
                return { content: [{ type: 'text', text: rejection }] }
            }
            return await tool.execute(args, ctx)
        },
    }
}

/**
 * docVersion 镜像跟踪：store 每次文档级变更（已提交事务/undo/redo/openDocument）
 * 广播一条 scope:'doc' 通知，逐条计数即与内核计数同语义的单调序数；零变更
 * 事务无通知不计。dispose = 摘除订阅（桥停机/回滚即调）。
 */
export function createDocVersionTracker(session: EditorSession): DocVersionTracker {
    let version = 0
    const unsubscribe = session.store.subscribe((change) => {
        if (change.scope === 'doc') version += 1
    })
    return {
        current: () => version,
        dispose: unsubscribe,
    }
}

/** 首个 supported 适配器即激活（调研 §3.3 决定 7：多适配器并存 P2 再扩白名单） */
export class AgentToolBridge {
    readonly #adapters: readonly AgentBridgeAdapter[]

    constructor(adapters: readonly AgentBridgeAdapter[]) {
        this.#adapters = adapters
    }

    /**
     * 挂载：无 supported 适配器 → 零注册、返回空句柄（不支持环境降级，编辑器
     * 其余功能零影响）；有 → 建 docVersion 镜像 + 产出守卫后的工具面 + 整批
     * 注册——任一失败：摘镜像、适配器整批回滚（枚举结果为空）、错误上抛带
     * 上下文（宿主挂载点显式记因，编辑器不受影响）。回滚 stop 的失败收敛为
     * 注脚（0001 评审①：清理失败不顶替主因）。
     *
     * deps 传给清单构建（票 0005 条件化注册）：按挂载时依赖/文档态裁剪清单内容，
     * 注册动作仍整批——FR-1「一次性完整注册，失败整批回滚」语义不变。
     */
    async mount(session: EditorSession, deps: ToolSurfaceDeps = {}): Promise<AgentToolsHandle> {
        const adapter = this.#adapters.find((candidate) => candidate.isSupported())
        if (adapter === undefined) {
            return { stop: async () => {} }
        }
        const tracker = createDocVersionTracker(session)
        const tools = buildToolDescriptors(session, tracker.current, deps).map(guardTool)
        try {
            await adapter.start(tools)
        } catch (error) {
            tracker.dispose()
            const reason = error instanceof Error ? error.message : String(error)
            let stopNote = ''
            try {
                await adapter.stop()
            } catch (stopError) {
                const stopReason = stopError instanceof Error ? stopError.message : String(stopError)
                stopNote = `（回滚 stop 亦失败：${stopReason}）`
            }
            throw new Error(`智能体工具面整批注册失败，已整批回滚${stopNote}：${reason}`)
        }
        return {
            stop: async () => {
                try {
                    await adapter.stop()
                } finally {
                    tracker.dispose()
                }
            },
        }
    }
}
