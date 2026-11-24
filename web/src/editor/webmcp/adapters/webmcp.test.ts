/**
 * WebMCP 适配器特性检测与生命周期（spec 0001 seam 4，调研 §1.2 API 面）：
 * mock document.modelContext 形状做分支单测——
 * - 无 document（Node/SSR）、无 modelContext、半实现（缺 unregisterTool）→
 *   不支持（零注册降级）；
 * - 完整形状 → 支持：start 逐工具 registerTool 恒等映射（name/description/
 *   inputSchema/annotations + options.signal 注册信号），execute 的取消信号
 *   优先取浏览器 extra.signal、缺省落注册信号；
 * - stop 逐名 unregisterTool + abort（在途调用可被取消），幂等。
 * 真浏览器行为归集成级人工项（spec 测试决策）。
 */
import { afterEach, describe, expect, it } from 'vitest'

import type { ToolDescriptor } from '../types'
import { createWebMcpAdapter } from './webmcp'

const globalScope = globalThis as { document?: unknown }
const originalDocument = globalScope.document

/** 假 modelContext：记录注册/注销调用（枚举面 = registered） */
class FakeModelContext {
    readonly registered = new Map<string, { tool: Record<string, unknown>; options?: { signal?: AbortSignal } }>()
    readonly unregisteredNames: string[] = []

    registerTool(tool: Record<string, unknown>, options?: { signal?: AbortSignal }): unknown {
        this.registered.set(tool.name as string, { tool, options })
        return { name: tool.name }
    }

    unregisterTool(name: string): void {
        this.unregisteredNames.push(name)
        this.registered.delete(name)
    }
}

function installDocument(modelContext: unknown): void {
    globalScope.document = modelContext === undefined ? {} : { modelContext }
}

afterEach(() => {
    globalScope.document = originalDocument
})

const sampleTool: ToolDescriptor = {
    name: 'get_template_overview',
    description: '读取当前模板概览（只读）',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    execute: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
}

describe('isSupported：document.modelContext 形状分支', () => {
    it('无 document 全局（Node 环境）不支持', () => {
        delete globalScope.document
        expect(createWebMcpAdapter().isSupported()).toBe(false)
    })

    it('document 无 modelContext 不支持', () => {
        installDocument(undefined)
        expect(createWebMcpAdapter().isSupported()).toBe(false)
    })

    it('modelContext 半实现（缺 unregisterTool）不支持', () => {
        installDocument({ registerTool: () => {} })
        expect(createWebMcpAdapter().isSupported()).toBe(false)
    })

    it('modelContext 非对象不支持', () => {
        installDocument('not-an-object')
        expect(createWebMcpAdapter().isSupported()).toBe(false)
    })

    it('完整形状支持', () => {
        installDocument(new FakeModelContext())
        expect(createWebMcpAdapter().isSupported()).toBe(true)
    })
})

describe('start/stop：注册映射与生命周期', () => {
    it('start 逐工具 registerTool 恒等映射并挂注册信号', async () => {
        const mc = new FakeModelContext()
        installDocument(mc)
        const adapter = createWebMcpAdapter()

        await adapter.start([sampleTool])

        const entry = mc.registered.get('get_template_overview')
        expect(entry, '工具已注册').toBeDefined()
        expect(entry!.tool.description).toBe(sampleTool.description)
        expect(entry!.tool.inputSchema).toEqual(sampleTool.inputSchema)
        expect(entry!.tool.annotations).toEqual({ readOnlyHint: true })
        expect(entry!.options?.signal).toBeInstanceOf(AbortSignal)
    })

    it('execute 取消信号：缺省落注册信号，extra.signal 优先透传；stop 后注册信号 aborted', async () => {
        const mc = new FakeModelContext()
        installDocument(mc)
        const adapter = createWebMcpAdapter()
        const observed: AbortSignal[] = []
        const probeTool: ToolDescriptor = {
            ...sampleTool,
            execute: async (_args, ctx) => {
                observed.push(ctx.signal)
                return { content: [{ type: 'text', text: 'ok' }] }
            },
        }
        await adapter.start([probeTool])

        const registered = mc.registered.get('get_template_overview')!
        const registerSignal = registered.options?.signal!
        const wiredExecute = registered.tool.execute as (
            input: unknown,
            extra?: { signal?: AbortSignal },
        ) => Promise<unknown>

        await wiredExecute({})
        expect(observed[0]).toBe(registerSignal)

        const browserSignal = new AbortController().signal
        await wiredExecute({}, { signal: browserSignal })
        expect(observed[1]).toBe(browserSignal)

        await adapter.stop()
        expect(registerSignal.aborted).toBe(true)
    })

    it('stop 逐名 unregisterTool 且幂等', async () => {
        const mc = new FakeModelContext()
        installDocument(mc)
        const adapter = createWebMcpAdapter()
        await adapter.start([sampleTool])

        await adapter.stop()
        expect(mc.unregisteredNames).toEqual(['get_template_overview'])
        expect(mc.registered.size).toBe(0)

        await adapter.stop()
        expect(mc.unregisteredNames).toEqual(['get_template_overview'])
    })

    it('isSupported 为假时 start 抛错（不静默）', async () => {
        delete globalScope.document
        await expect(createWebMcpAdapter().start([sampleTool])).rejects.toThrow(/modelContext 不可用/)
    })
})
