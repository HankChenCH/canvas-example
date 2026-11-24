/**
 * 桥闭环（spec 0001 seam 1/4，工单 0001）：MockAdapter 实现统一契约，headless
 * 验证 FR-1 三条工单级场景与 docVersion 镜像跟踪——
 * - 支持环境挂载后整批注册；注册→调用→读取工具 docVersion 不变→undo 回放后前进；
 * - 任一注册失败整批回滚（适配器枚举结果为空）、错误上抛带上下文；
 * - 不符合 inputSchema 的调用被桥拒绝、返回可自纠描述、不进 execute；
 * - 不支持环境零注册、编辑器其余功能不受影响；
 * - stop 注销全部工具（幂等）；
 * - docVersion 镜像与内核计数同语义（已提交事务/undo/redo/openDocument 各 +1，
 *   零变更事务不计；宿主安装的 canvas-editor 尚无内核 docVersion 字段，镜像走
 *   store doc 通知计数，内核发布后语义恒等）；
 * - validateToolArgs 表驱动：required/类型/枚举/未声明键宽容/非对象。
 */
import { describe, expect, it } from 'vitest'

import { EditorSession, type Canvas, type FrameScheduler, type TextLayer } from '@hankchen/canvas-editor'

import { startAgentTools } from './index'
import { validateToolArgs, createDocVersionTracker } from './bridge'
import type { AgentBridgeAdapter, JsonSchema, ToolDescriptor, ToolResult } from './types'

const nullScheduler: FrameScheduler = () => () => {}

/** 测试夹具：与 canvas-editor 测试夹具同形的最小合法 TextLayer（期望值独立来源） */
function textLayerFixture(overrides: { name?: string; text?: string } = {}): TextLayer {
    return {
        type: 'TextLayer',
        name: overrides.name ?? '',
        visible: true,
        priority: 10,
        shape: {
            width: 100,
            height: 50,
            autoWidth: false,
            autoHeight: false,
            lineHeight: 1.2,
            padding: { top: 0, bottom: 0, left: 0, right: 0 },
            border: { top: null, bottom: null, left: null, right: null },
            backgroundColor: null,
        },
        align: { horizontal: 'left', vertical: 'top' },
        position: { anchor: 'top-left', x: 0, y: 0 },
        text: overrides.text ?? '原文',
        expression: null,
        font: '',
        fontSize: 16,
        fontColor: '#111827',
        angle: 0,
        autowrap: false,
    }
}

const makeSession = (layers: Canvas['layers'] = [textLayerFixture({ name: '姓名' })]): EditorSession => {
    const session = new EditorSession({ scheduleFrame: nullScheduler })
    session.openDocument({
        width: 800,
        height: 600,
        background: { color: '#ffffff', image: null },
        layers,
    })
    return session
}

/** 统一契约的测试替身：注册面用 Map 枚举（枚举结果 = registered），可注入注册失败 */
class MockAdapter implements AgentBridgeAdapter {
    readonly id = 'mock'
    supported = true
    /** start 时遇到该工具名抛错（模拟任一注册失败） */
    failOnName: string | null = null
    readonly registered = new Map<string, ToolDescriptor>()
    startedCount = 0
    stoppedCount = 0

    isSupported(): boolean {
        return this.supported
    }

    async start(tools: readonly ToolDescriptor[]): Promise<void> {
        this.startedCount += 1
        for (const tool of tools) {
            if (this.failOnName === tool.name) {
                throw new Error(`注册 ${tool.name} 失败（模拟）`)
            }
            this.registered.set(tool.name, tool)
        }
    }

    async stop(): Promise<void> {
        this.stoppedCount += 1
        this.registered.clear()
    }
}

const callContext = () => ({ signal: new AbortController().signal })

/** stop 抛错且不清理注册表的适配器（0001 评审①②错误路径：stop 失败不吞不顶替） */
class ThrowingStopAdapter extends MockAdapter {
    override async stop(): Promise<void> {
        this.stoppedCount += 1
        throw new Error('stop 失败（模拟）')
    }
}

/** 从统一契约结果取首段文本并解析 JSON（工具结果标准化 {content:[{type:'text'}]}） */
function parseResultText(result: ToolResult): Record<string, unknown> {
    const first = result.content[0]
    if (first === undefined || first.type !== 'text') throw new Error('结果缺 text 段')
    return JSON.parse(first.text) as Record<string, unknown>
}

describe('桥闭环（MockAdapter，FR-1 工单级场景）', () => {
    it('支持环境挂载后整批注册；读取调用返回概览且 docVersion 不变；undo 回放后版本前进', async () => {
        const session = makeSession()
        const mock = new MockAdapter()
        const handle = await startAgentTools(session, { adapters: [mock] })

        const tool = mock.registered.get('get_template_overview')
        expect(tool, 'tracer 工具应已整批注册').toBeDefined()
        expect(tool!.annotations?.readOnlyHint).toBe(true)

        session.updateSpec(['layers', 0], ['text'], '改过')
        // 镜像起点 = 桥挂载时点（0），一次已提交事务 +1 → 1
        const first = parseResultText(await tool!.execute({}, callContext()))
        expect(first.hasDocument).toBe(true)
        expect(first.docVersion).toBe(1)
        const canvas = first.canvas as Record<string, unknown>
        expect(canvas.width).toBe(800)
        expect(canvas.height).toBe(600)
        expect(canvas.background).toEqual({ color: '#ffffff', image: null })
        const outline = first.layerOutline as Record<string, unknown>[]
        expect(outline).toHaveLength(1)
        expect(outline[0]!).toMatchObject({ address: 'layers/0', name: '姓名', type: 'TextLayer', visible: true })

        // 只读调用不推进版本（readOnlyHint 成立）
        const second = parseResultText(await tool!.execute({}, callContext()))
        expect(second.docVersion).toBe(1)

        // undo 回放 +1 → 概览即时反映新版本（stale state rejection 的凭据源）
        session.undo()
        const afterUndo = parseResultText(await tool!.execute({}, callContext()))
        expect(afterUndo.docVersion).toBe(2)

        await handle.stop()
    })

    it('任一注册失败整批回滚：适配器枚举结果为空、错误上抛带上下文', async () => {
        const session = makeSession()
        const mock = new MockAdapter()
        mock.failOnName = 'get_template_overview'

        await expect(startAgentTools(session, { adapters: [mock] })).rejects.toThrow(/整批注册失败.*get_template_overview/)
        expect(mock.registered.size).toBe(0)
        expect(mock.stoppedCount).toBeGreaterThanOrEqual(1)
    })

    it('不符合 inputSchema 的调用被桥拒绝并返回可自纠描述，不进 execute', async () => {
        const session = makeSession()
        const mock = new MockAdapter()
        const handle = await startAgentTools(session, { adapters: [mock] })
        const tool = mock.registered.get('get_template_overview')!

        const result = await tool.execute(null as unknown as Record<string, unknown>, callContext())
        const first = result.content[0]
        const text = first !== undefined && first.type === 'text' ? first.text : ''
        expect(text).toContain('参数必须是')
        expect(text).toContain('inputSchema')
        // 未进 execute：返回的不是概览（无 docVersion 键），文档状态零接触
        expect(text).not.toContain('docVersion')
        const tracker = createDocVersionTracker(session)
        expect(tracker.current()).toBe(0)
        tracker.dispose()

        await handle.stop()
    })

    it('不支持环境零注册：无智能体工具，编辑器其余功能不受影响', async () => {
        const session = makeSession()
        const mock = new MockAdapter()
        mock.supported = false

        const handle = await startAgentTools(session, { adapters: [mock] })
        expect(mock.startedCount).toBe(0)
        expect(mock.registered.size).toBe(0)

        // 编辑器主功能零影响：提交事务照常落库、可撤销
        session.updateSpec(['layers', 0], ['text'], '正常编辑')
        expect(session.store.doc!.layers[0]).toMatchObject({ text: '正常编辑' })
        expect(session.canUndo).toBe(true)
        await handle.stop()
        expect(mock.stoppedCount).toBe(0)
    })

    it('stop 注销全部工具且幂等', async () => {
        const session = makeSession()
        const mock = new MockAdapter()
        const handle = await startAgentTools(session, {
            adapters: [mock],
            saveTemplate: async () => ({ ok: true, templateId: 1, updatedAt: '2026-11-24T00:00:00.000Z' }),
        })
        // 工具面 = 只读 4 个（票 0002）+ 写面 add_layer/update_layer_spec/set_layer_expression
        //（票 0003）+ batch_update_layers 与 undo/redo（票 0004）+ save_template（票 0005：
        // 条件化注册的有文档 + 已接线两半边齐备 → 入列）
        expect(mock.registered.size).toBe(11)

        await handle.stop()
        expect(mock.registered.size).toBe(0)
        await handle.stop()
        expect(mock.stoppedCount).toBe(2)
    })
})

describe('docVersion 镜像跟踪（宿主桥，与内核计数同语义）', () => {
    it('已提交事务/undo/redo/openDocument 各 +1，零变更事务不计', () => {
        const session = makeSession([textLayerFixture({ text: '原文' })])
        const tracker = createDocVersionTracker(session)
        // 镜像起点 = 挂载时点（0，不回溯挂载前的文档通知）；起点数值对
        // stale-rejection 等值判据无关紧要，单调性才是凭据
        expect(tracker.current()).toBe(0)

        session.updateSpec(['layers', 0], ['text'], '改过')
        expect(tracker.current()).toBe(1)

        session.updateSpec(['layers', 0], ['text'], '改过')
        expect(tracker.current()).toBe(1)

        session.undo()
        expect(tracker.current()).toBe(2)

        session.redo()
        expect(tracker.current()).toBe(3)

        session.openDocument({ width: 400, height: 300, background: null, layers: [textLayerFixture()] })
        expect(tracker.current()).toBe(4)

        tracker.dispose()
    })

    it('dispose 后停止计数（桥停机即摘除镜像）', () => {
        const session = makeSession()
        const tracker = createDocVersionTracker(session)
        tracker.dispose()

        session.updateSpec(['layers', 0], ['text'], '桥停机后的编辑')
        expect(tracker.current()).toBe(0)
    })
})

describe('validateToolArgs：schema 宽松校验（宽松校验 + 代码严格校验的宽松侧）', () => {
    const sampleSchema: JsonSchema = {
        type: 'object',
        properties: {
            path: { type: 'string', description: '图层机器地址' },
            count: { type: 'number' },
            mode: { type: 'string', enum: ['front', 'back'] },
        },
        required: ['path'],
    }

    const cases: ReadonlyArray<{ name: string; args: unknown; error: RegExp | null }> = [
        { name: '合法全参通过', args: { path: 'layers/0', count: 3, mode: 'front' }, error: null },
        { name: '未声明的多余键宽容放行', args: { path: 'layers/0', extra: 'x' }, error: null },
        { name: '缺必填参数报错点名参数名', args: { count: 1 }, error: /缺少必填参数.*path/ },
        { name: '参数类型不符报错应为类型', args: { path: 42 }, error: /path.*string.*收到 number/ },
        { name: '枚举外值拒绝并列出可选项', args: { path: 'layers/0', mode: 'middle' }, error: /mode.*front \| back/ },
        { name: '数组形参被拒绝并给期望 schema', args: ['layers/0'], error: /参数必须是.*inputSchema/ },
        { name: 'null 被拒绝', args: null, error: /参数必须是/ },
    ]

    for (const c of cases) {
        it(c.name, () => {
            const rejection = validateToolArgs(c.args, sampleSchema)
            if (c.error === null) expect(rejection).toBeNull()
            else expect(rejection).toMatch(c.error)
        })
    }
})

describe('生命周期错误路径收口（0001 评审①②）', () => {
    it('评审①：注册失败回滚时适配器 stop 抛错不顶替包装错误', async () => {
        const session = makeSession()
        const mock = new ThrowingStopAdapter()
        mock.failOnName = 'get_template_overview'

        await expect(startAgentTools(session, { adapters: [mock] })).rejects.toThrow(
            /整批注册失败.*get_template_overview/,
        )
    })

    it('评审②：handle.stop 遇适配器 stop 抛错仍摘除 docVersion 镜像（错误上抛不吞）', async () => {
        const session = makeSession()
        const mock = new ThrowingStopAdapter()
        const handle = await startAgentTools(session, { adapters: [mock] })
        const tool = mock.registered.get('get_template_overview')!
        const before = JSON.parse((await tool.execute({}, callContext())).content[0]!.text) as { docVersion: number }

        // stop 抛错：错误上抛（不吞），但镜像必须在 finally 里摘除
        await expect(handle.stop()).rejects.toThrow(/stop 失败/)

        // 镜像已摘除：此后文档变更不再推进版本（泄漏则 +1）
        session.updateSpec(['layers', 0], ['text'], '停机后的编辑')
        const after = JSON.parse((await tool.execute({}, callContext())).content[0]!.text) as { docVersion: number }
        expect(after.docVersion, '镜像应已随 stop 摘除（冻结在停机时点）').toBe(before.docVersion)
    })
})
