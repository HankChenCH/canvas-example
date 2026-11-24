/**
 * 只读工具面 FR-2 全量场景（spec 0001 seam 1 桥闭环，工单 0002）：MockAdapter 驱动
 * 桥，只断言统一契约外部行为（期望值 = 夹具字面量，独立来源）——
 * - Given 底图 + 2 个文本图层 + 绑定数据源（姓名/日期字段）：get_template_overview
 *   返回画布尺寸背景与大纲；get_layer_detail 按 path 返回指定层完整 spec；find_layers
 *   按 type / nameIncludes / hasExpression 过滤返回 path 清单；get_datasource_fields
 *   返回字段清单（嵌套字段平铺为点路径）；
 * - 异常流：get_layer_detail 语法非法/越界 path 返回可自纠错误；find_layers 空匹配
 *   返回空清单非错误；get_datasource_fields 未绑定返回空清单 + 提示文本（不报错）；
 * - 只读性：四个只读工具全部 readOnlyHint:true，调用后 docVersion 不变；
 * - 无打开文档：图层读工具降级 hasDocument:false。
 */
import { describe, expect, it } from 'vitest'

import {
    EditorSession,
    createTemplateTable,
    layerBoxByPath,
    type Canvas,
    type FrameScheduler,
    type TextLayer,
} from '@hankchen/canvas-editor'
import type { ImageLayer } from '@hankchen/canvas'

import { startAgentTools } from './index'
import { createDocVersionTracker } from './bridge'
import type { AgentBridgeAdapter, ToolDescriptor, ToolResult } from './types'

const nullScheduler: FrameScheduler = () => () => {}

/** 最小合法 Shape（底图/文本层共用；期望值独立来源——手工字面量） */
function shapeFixture(width: number, height: number) {
    return {
        width,
        height,
        autoWidth: false,
        autoHeight: false,
        lineHeight: 1.2,
        padding: { top: 0, bottom: 0, left: 0, right: 0 },
        border: { top: null, bottom: null, left: null, right: null },
        backgroundColor: null,
    }
}

/** 底图夹具：与 canvas-editor 测试夹具同形的最小合法 ImageLayer */
function imageLayerFixture(overrides: { name?: string } = {}): ImageLayer {
    return {
        type: 'ImageLayer',
        name: overrides.name ?? '底图',
        visible: true,
        priority: 10,
        shape: shapeFixture(300, 200),
        align: { horizontal: 'left', vertical: 'top' },
        position: { anchor: 'top-left', x: 0, y: 0 },
        src: null,
        expression: null,
    }
}

/** 文本层夹具：最小合法 TextLayer；expression 标记时 text 恒镜像表达式原文 */
function textLayerFixture(
    overrides: { name?: string; text?: string; expression?: string | null } = {},
): TextLayer {
    const expression = overrides.expression ?? null
    return {
        type: 'TextLayer',
        name: overrides.name ?? '',
        visible: true,
        priority: 10,
        shape: shapeFixture(100, 50),
        align: { horizontal: 'left', vertical: 'top' },
        position: { anchor: 'top-left', x: 0, y: 0 },
        text: overrides.text ?? expression ?? '原文',
        expression,
        font: '',
        fontSize: 16,
        fontColor: '#111827',
        angle: 0,
        autowrap: false,
    }
}

/** FR-2 数据源 schema（draft-07）：姓名/日期字段（description 即工单字段语义） */
const nameDateSchema = {
    type: 'object',
    properties: {
        name: { type: 'string', description: '姓名' },
        date: { type: 'string', format: 'date', description: '日期' },
    },
}

const makeSession = (layers: Canvas['layers']): EditorSession => {
    const session = new EditorSession({ scheduleFrame: nullScheduler })
    session.openDocument({
        width: 800,
        height: 600,
        background: { color: '#ffffff', image: null },
        layers,
    })
    return session
}

/** FR-2 全量会话：底图 + 2 文本层（姓名已接线 {{name}}）+ 注入姓名/日期数据源 schema */
async function mountFr2Session() {
    const session = makeSession([
        imageLayerFixture(),
        textLayerFixture({ name: '姓名', text: '{{name}}', expression: '{{name}}' }),
        textLayerFixture({ name: '日期' }),
    ])
    session.setDataSourceSchema(nameDateSchema)
    const mock = new MockAdapter()
    const handle = await startAgentTools(session, { adapters: [mock] })
    return { session, mock, handle }
}

/** 统一契约的测试替身：注册面用 Map 枚举（枚举结果 = registered）——桥闭环驱动器 */
class MockAdapter implements AgentBridgeAdapter {
    readonly id = 'mock'
    supported = true
    readonly registered = new Map<string, ToolDescriptor>()
    startedCount = 0
    stoppedCount = 0

    isSupported(): boolean {
        return this.supported
    }

    async start(tools: readonly ToolDescriptor[]): Promise<void> {
        this.startedCount += 1
        for (const tool of tools) {
            this.registered.set(tool.name, tool)
        }
    }

    async stop(): Promise<void> {
        this.stoppedCount += 1
        this.registered.clear()
    }
}

const callContext = () => ({ signal: new AbortController().signal })

function resultText(result: ToolResult): string {
    const first = result.content[0]
    if (first === undefined || first.type !== 'text') throw new Error('结果缺 text 段')
    return first.text
}

/** 从统一契约结果取首段文本并解析 JSON（只读工具成功态返回 JSON 文本段） */
function parseResultText(result: ToolResult): Record<string, unknown> {
    return JSON.parse(resultText(result)) as Record<string, unknown>
}

describe('FR-2 全量场景：四只读工具（底图 + 2 文本层 + 绑定数据源姓名/日期）', () => {
    it('get_template_overview 返回画布尺寸背景与底图+两文本层大纲（含表达式前置）', async () => {
        const { mock, handle } = await mountFr2Session()
        const tool = mock.registered.get('get_template_overview')
        expect(tool, '概览工具应已注册').toBeDefined()

        const overview = parseResultText(await tool!.execute({}, callContext()))
        expect(overview.hasDocument).toBe(true)
        expect(overview.canvas).toEqual({ width: 800, height: 600, background: { color: '#ffffff', image: null } })
        const outline = overview.layerOutline as Record<string, unknown>[]
        expect(outline).toHaveLength(3)
        // 根层按视觉层级序（内核面板口径：数组逆序，顶部 = 视觉最上层 = layers/2）
        expect(outline[0]).toMatchObject({ address: 'layers/2', name: '日期', type: 'TextLayer' })
        expect(outline[1]).toMatchObject({
            address: 'layers/1',
            name: '姓名',
            type: 'TextLayer',
            expressionPrefix: '{{name}}',
        })
        expect(outline[2]).toMatchObject({ address: 'layers/0', name: '底图', type: 'ImageLayer', visible: true })
        await handle.stop()
    })

    it('get_layer_detail 按 path 返回指定文本层完整 spec（地址回显 + docVersion）', async () => {
        const { mock, handle } = await mountFr2Session()
        const tool = mock.registered.get('get_layer_detail')
        expect(tool, '图层详情工具应已注册').toBeDefined()

        const detail = parseResultText(await tool!.execute({ path: 'layers/1' }, callContext()))
        expect(detail.hasDocument).toBe(true)
        expect(detail.address).toBe('layers/1')
        // 完整 spec = 打开文档时的夹具字面量（期望独立来源，非实现算出）
        expect(detail.layer).toEqual(textLayerFixture({ name: '姓名', text: '{{name}}', expression: '{{name}}' }))
        expect(detail.docVersion).toBe(0)
        await handle.stop()
    })

    it('get_layer_detail 语法非法 path 返回可自纠错误（点名地址示例）', async () => {
        const { mock, handle } = await mountFr2Session()
        const tool = mock.registered.get('get_layer_detail')!

        const text = resultText(await tool.execute({ path: 'layers//0' }, callContext()))
        expect(text).toMatch(/地址/)
        expect(text).toContain('layers//0')
        expect(text).toContain('layers/0')
        expect(text).not.toContain('"layer"')
        await handle.stop()
    })

    it('get_layer_detail 语法合法但越界 path 返回可自纠错误不报错', async () => {
        const { mock, handle } = await mountFr2Session()
        const tool = mock.registered.get('get_layer_detail')!

        const text = resultText(await tool.execute({ path: 'layers/9' }, callContext()))
        expect(text).toContain('layers/9')
        expect(text).toMatch(/图层/)
        await handle.stop()
    })

    it('find_layers 按类型过滤返回文本层 path 清单', async () => {
        const { mock, handle } = await mountFr2Session()
        const tool = mock.registered.get('find_layers')
        expect(tool, '图层查找工具应已注册').toBeDefined()

        const found = parseResultText(await tool!.execute({ type: 'TextLayer' }, callContext()))
        expect(found.hasDocument).toBe(true)
        expect(found.count).toBe(2)
        // 与概览大纲同序（视觉层级序），保证智能体两工具读到的清单可互相对照
        expect(found.paths).toEqual(['layers/2', 'layers/1'])
        await handle.stop()
    })

    it('find_layers 按名称含字过滤返回匹配 path', async () => {
        const { mock, handle } = await mountFr2Session()
        const tool = mock.registered.get('find_layers')!

        const found = parseResultText(await tool.execute({ nameIncludes: '姓名' }, callContext()))
        expect(found.count).toBe(1)
        expect(found.paths).toEqual(['layers/1'])
        await handle.stop()
    })

    it('find_layers 按 hasExpression 过滤返回接线/未接线层', async () => {
        const { mock, handle } = await mountFr2Session()
        const tool = mock.registered.get('find_layers')!

        const wired = parseResultText(await tool.execute({ hasExpression: true }, callContext()))
        expect(wired.paths).toEqual(['layers/1'])

        const statics = parseResultText(await tool.execute({ hasExpression: false }, callContext()))
        expect(statics.paths).toEqual(['layers/2', 'layers/0'])
        await handle.stop()
    })

    it('find_layers 多过滤条件按 AND 收敛', async () => {
        const { mock, handle } = await mountFr2Session()
        const tool = mock.registered.get('find_layers')!

        const found = parseResultText(
            await tool.execute({ type: 'TextLayer', nameIncludes: '日期' }, callContext()),
        )
        expect(found.paths).toEqual(['layers/2'])
        await handle.stop()
    })

    it('find_layers 空匹配返回空清单非错误', async () => {
        const { mock, handle } = await mountFr2Session()
        const tool = mock.registered.get('find_layers')!

        const found = parseResultText(await tool.execute({ nameIncludes: '不存在' }, callContext()))
        expect(found.count).toBe(0)
        expect(found.paths).toEqual([])
        await handle.stop()
    })

    it('get_datasource_fields 返回绑定数据源字段清单（含类型与描述）', async () => {
        const { mock, handle } = await mountFr2Session()
        const tool = mock.registered.get('get_datasource_fields')
        expect(tool, '数据源字段工具应已注册').toBeDefined()

        const fields = parseResultText(await tool!.execute({}, callContext()))
        expect(fields.bound).toBe(true)
        expect(fields.count).toBe(2)
        expect(fields.fields).toEqual([
            { path: 'name', type: 'string', description: '姓名' },
            { path: 'date', type: 'string', format: 'date', description: '日期' },
        ])
        await handle.stop()
    })

    it('get_datasource_fields 嵌套字段平铺为点路径（分支节点不入列）', async () => {
        const session = makeSession([imageLayerFixture()])
        session.setDataSourceSchema({
            type: 'object',
            properties: {
                student: {
                    type: 'object',
                    properties: {
                        name: { type: 'string', description: '姓名' },
                        date: { type: 'string', format: 'date', description: '日期' },
                    },
                },
            },
        })
        const mock = new MockAdapter()
        const handle = await startAgentTools(session, { adapters: [mock] })
        const tool = mock.registered.get('get_datasource_fields')!

        const fields = parseResultText(await tool.execute({}, callContext()))
        expect(fields.count).toBe(2)
        expect(fields.fields).toEqual([
            { path: 'student.name', type: 'string', description: '姓名' },
            { path: 'student.date', type: 'string', format: 'date', description: '日期' },
        ])
        await handle.stop()
    })

    it('get_datasource_fields 未绑定返回空清单与提示文本，调用不报错', async () => {
        const { session, mock, handle } = await mountFr2Session()
        // 覆盖未绑态：同会话清空声明（重注入/清除走同一入口）
        session.setDataSourceSchema(null)
        const tool = mock.registered.get('get_datasource_fields')!

        const fields = parseResultText(await tool.execute({}, callContext()))
        expect(fields.bound).toBe(false)
        expect(fields.count).toBe(0)
        expect(fields.fields).toEqual([])
        expect(fields.hint).toMatch(/数据源/)
        await handle.stop()
    })

    it('四工具全部 readOnlyHint:true 且调用后 docVersion 不变', async () => {
        const { session, mock, handle } = await mountFr2Session()
        const tracker = createDocVersionTracker(session)
        for (const name of ['get_template_overview', 'get_layer_detail', 'find_layers', 'get_datasource_fields']) {
            const tool = mock.registered.get(name)
            expect(tool, `${name} 应已注册`).toBeDefined()
            expect(tool!.annotations?.readOnlyHint, `${name} 应声明只读`).toBe(true)
            await tool!.execute(name === 'get_layer_detail' ? { path: 'layers/0' } : {}, callContext())
        }
        expect(tracker.current(), '只读调用不推进文档版本').toBe(0)

        // 敏感性对照：写操作确实推进版本（版本镜子活着，只读不变的断言非空转）
        session.updateSpec(['layers', 0], ['name'], '改过')
        expect(tracker.current()).toBe(1)
        tracker.dispose()
        await handle.stop()
    })

    it('无打开文档时 get_layer_detail / find_layers 降级 hasDocument:false 不报错', async () => {
        const session = new EditorSession({ scheduleFrame: nullScheduler })
        const mock = new MockAdapter()
        const handle = await startAgentTools(session, { adapters: [mock] })

        const detail = parseResultText(
            await mock.registered.get('get_layer_detail')!.execute({ path: 'layers/0' }, callContext()),
        )
        expect(detail.hasDocument).toBe(false)

        const found = parseResultText(await mock.registered.get('find_layers')!.execute({}, callContext()))
        expect(found.hasDocument).toBe(false)
        expect(found.paths).toEqual([])
        await handle.stop()
    })
})

// ---- 写面（票 0003：FR-3/FR-4/FR-6/FR-7）----

/** 写面会话：底图 + 1 文本层（日期）——新层预期落 layers/2（手算自夹具字面量） */
async function mountWriteSession() {
    const session = makeSession([imageLayerFixture(), textLayerFixture({ name: '日期' })])
    const mock = new MockAdapter()
    const handle = await startAgentTools(session, { adapters: [mock] })
    return { session, mock, handle }
}

/** 当前文档版本（经概览工具读出——版本凭据的权威来源是工具面自身） */
async function currentDocVersion(mock: MockAdapter): Promise<number> {
    const overview = parseResultText(await mock.registered.get('get_template_overview')!.execute({}, callContext()))
    return overview.docVersion as number
}

describe('FR-3 写面：add_layer 新增文本层（锚点+偏移定位）', () => {
    // spec 场景「锚点 top-center」= 内核九锚点 ANCHORS 的顶边中点 'top'（内核词汇权威）
    it('锚点 top-center + 偏移落位：返回新 path、图层盒落手算位置、概览大纲立即含新层', async () => {
        const { session, mock, handle } = await mountWriteSession()
        const versionBefore = await currentDocVersion(mock)

        const add = mock.registered.get('add_layer')
        expect(add, 'add_layer 应已注册').toBeDefined()
        const result = parseResultText(
            await add!.execute(
                {
                    docVersion: versionBefore,
                    type: 'TextLayer',
                    name: '姓名',
                    anchor: 'top',
                    x: 0,
                    y: 24,
                    width: 200,
                    height: 60,
                },
                callContext(),
            ),
        )
        // 期望值独立来源：夹具 2 层 → 新层数组尾下标 2；盒左上 = 锚点偏移 (800−200)/2 = 300 + x 偏移 0，0 + y 偏移 24
        expect(result).toMatchObject({
            ok: true,
            path: 'layers/2',
            name: '姓名',
            type: 'TextLayer',
            position: { anchor: 'top', x: 0, y: 24 },
        })
        expect(result.docVersion).toBe(versionBefore + 1)

        const layer = session.store.doc!.layers[2]!
        expect(layer.position).toEqual({ anchor: 'top', x: 0, y: 24 })
        expect(layer).toMatchObject({ name: '姓名', type: 'TextLayer' })

        // 落位（内核盒几何）：文档 800 宽、层 200×60 → top 锚点水平居中 x=300，盒顶 = y 偏移 24
        const box = layerBoxByPath(session.store.doc!, ['layers', 2])
        expect(box).toMatchObject({ x: 300, y: 24, width: 200, height: 60 })

        // 面板同步（UI 同源）：概览大纲立即含新层（无需任何手动刷新）
        const overview = parseResultText(await mock.registered.get('get_template_overview')!.execute({}, callContext()))
        const outline = overview.layerOutline as Record<string, unknown>[]
        expect(outline[0]).toMatchObject({ address: 'layers/2', name: '姓名', type: 'TextLayer' })
        await handle.stop()
    })

    it('缺省尺寸与零偏移可用：只给 type/name/anchor 时落内核缺省形态', async () => {
        const { session, mock, handle } = await mountWriteSession()
        const versionBefore = await currentDocVersion(mock)

        const result = parseResultText(
            await mock.registered
                .get('add_layer')!
                .execute({ docVersion: versionBefore, type: 'TextLayer', name: '', anchor: 'top-left' }, callContext()),
        )
        expect(result).toMatchObject({ ok: true, path: 'layers/2' })
        const layer = session.store.doc!.layers[2]!
        // 内核缺省形态（createDefaultLayer TextLayer）：200×60、缺省文本「文本」
        expect(layer.shape).toMatchObject({ width: 200, height: 60 })
        expect((layer as { text: string }).text).toBe('文本')
        expect(layer.position).toEqual({ anchor: 'top-left', x: 0, y: 0 })
        await handle.stop()
    })

    it('FR-6：单次 add_layer 调用 undo 栈恰好新增一步，undo 一次整层回退', async () => {
        const { session, mock, handle } = await mountWriteSession()
        const versionBefore = await currentDocVersion(mock)
        const stepsBefore = session.store.history.length

        await mock.registered
            .get('add_layer')!
            .execute(
                { docVersion: versionBefore, type: 'TextLayer', name: '姓名', anchor: 'top', x: 0, y: 0 },
                callContext(),
            )
        expect(session.store.history.length - stepsBefore, '单次写调用恰一步历史').toBe(1)

        // 再一次独立调用各成一步（离散动作不并步）
        await mock.registered
            .get('add_layer')!
            .execute(
                { docVersion: versionBefore + 1, type: 'TextLayer', name: '电话', anchor: 'top', x: 0, y: 120 },
                callContext(),
            )
        expect(session.store.history.length - stepsBefore).toBe(2)

        session.undo()
        expect(session.store.doc!.layers, 'undo 一次只回退最后一次建层').toHaveLength(3)
        expect(session.store.doc!.layers.map((l) => l.name)).toEqual(['底图', '日期', '姓名'])
        session.undo()
        expect(session.store.doc!.layers.map((l) => l.name)).toEqual(['底图', '日期'])
        await handle.stop()
    })
})

describe('FR-7 写前 docVersion 过期拒绝（stale state rejection）', () => {
    it('持过期版本提交 add_layer：拒绝、返回当前版本与重读指引、无部分写入', async () => {
        const { session, mock, handle } = await mountWriteSession()
        const fresh = await currentDocVersion(mock)

        // 用户手动改动：版本前进（独立于工具面的内核直写，模拟面板编辑）
        session.updateSpec(['layers', 1], ['name'], '日期改')
        const current = await currentDocVersion(mock)
        expect(current).toBe(fresh + 1)

        const stepsBefore = session.store.history.length
        const layersBefore = session.store.doc!.layers.length
        const resultText = (
            await mock.registered
                .get('add_layer')!
                .execute(
                    { docVersion: fresh, type: 'TextLayer', name: '姓名', anchor: 'top', x: 0, y: 0 },
                    callContext(),
                )
        ).content[0]!.text
        expect(resultText).toMatch(/拒绝/)
        expect(resultText).toContain(`docVersion=${current}`)
        expect(resultText).toMatch(/get_template_overview/)

        // 无部分写入：图层清单、历史、版本全部保持调用前状态
        expect(session.store.doc!.layers).toHaveLength(layersBefore)
        expect(session.store.doc!.layers.map((l) => l.name)).toEqual(['底图', '日期改'])
        expect(session.store.history.length).toBe(stepsBefore)
        expect(await currentDocVersion(mock)).toBe(current)
        await handle.stop()
    })
})

describe('FR-3 写面：update_layer_spec 逐字段改属性', () => {
    it('改 fontSize 生效：图层属性读取立即反映新值、版本前进', async () => {
        const { session, mock, handle } = await mountWriteSession()
        const fresh = await currentDocVersion(mock)

        const result = parseResultText(
            await mock.registered
                .get('update_layer_spec')!
                .execute({ docVersion: fresh, path: 'layers/1', key: 'fontSize', value: 32 }, callContext()),
        )
        expect(result).toMatchObject({ ok: true, path: 'layers/1', key: 'fontSize', value: 32 })
        expect(result.docVersion).toBe(fresh + 1)
        expect((session.store.doc!.layers[1] as { fontSize: number }).fontSize).toBe(32)

        // 画布同步（UI 同源）：图层详情立即读到新字号
        const detail = parseResultText(
            await mock.registered.get('get_layer_detail')!.execute({ path: 'layers/1' }, callContext()),
        )
        expect((detail.layer as { fontSize: number }).fontSize).toBe(32)
        await handle.stop()
    })

    it('FR-6：单次 update_layer_spec 恰一步历史，undo 一次还原', async () => {
        const { session, mock, handle } = await mountWriteSession()
        const fresh = await currentDocVersion(mock)
        const stepsBefore = session.store.history.length

        await mock.registered
            .get('update_layer_spec')!
            .execute({ docVersion: fresh, path: 'layers/1', key: 'fontSize', value: 32 }, callContext())
        expect(session.store.history.length - stepsBefore, '单次写调用恰一步历史').toBe(1)

        session.undo()
        expect((session.store.doc!.layers[1] as { fontSize: number }).fontSize).toBe(16)
        await handle.stop()
    })

    it('非法 key 返回可自纠错误（列出该层合法键面），文档与版本不变', async () => {
        const { session, mock, handle } = await mountWriteSession()
        const fresh = await currentDocVersion(mock)
        const docBefore = JSON.stringify(session.store.doc)
        const versionBefore = await currentDocVersion(mock)

        // 内核 updateSpec 对悬空键照写不误（尾段原位赋值）——工具层必须先行拦下
        const text = (
            await mock.registered
                .get('update_layer_spec')!
                .execute({ docVersion: fresh, path: 'layers/1', key: 'shape.notAKey', value: 1 }, callContext())
        ).content[0]!.text
        expect(text).toMatch(/不支持.*字段|合法键/)
        expect(text).toContain('fontSize')
        expect(JSON.stringify(session.store.doc)).toBe(docBefore)
        expect(await currentDocVersion(mock)).toBe(versionBefore)
        await handle.stop()
    })

    it('越界值返回可自纠错误（点名值域），文档与版本不变', async () => {
        const { session, mock, handle } = await mountWriteSession()
        const fresh = await currentDocVersion(mock)
        const docBefore = JSON.stringify(session.store.doc)
        const versionBefore = await currentDocVersion(mock)

        for (const bad of [0, -5, 1.5]) {
            const text = (
                await mock.registered
                    .get('update_layer_spec')!
                    .execute({ docVersion: fresh, path: 'layers/1', key: 'fontSize', value: bad }, callContext())
            ).content[0]!.text
            expect(text, `fontSize=${bad} 应被值域拒绝`).toMatch(/字号|fontSize/)
            expect(JSON.stringify(session.store.doc), `fontSize=${bad} 文档零变更`).toBe(docBefore)
        }
        expect(await currentDocVersion(mock)).toBe(versionBefore)
        await handle.stop()
    })

    it('越界 path（无对应图层）返回可自纠错误，文档与版本不变', async () => {
        const { session, mock, handle } = await mountWriteSession()
        const fresh = await currentDocVersion(mock)
        const docBefore = JSON.stringify(session.store.doc)
        const versionBefore = await currentDocVersion(mock)

        const text = (
            await mock.registered
                .get('update_layer_spec')!
                .execute({ docVersion: fresh, path: 'layers/9', key: 'fontSize', value: 32 }, callContext())
        ).content[0]!.text
        expect(text).toMatch(/无对应图层|find_layers/)
        expect(JSON.stringify(session.store.doc)).toBe(docBefore)
        expect(await currentDocVersion(mock)).toBe(versionBefore)
        await handle.stop()
    })
})

describe('FR-4 写面：set_layer_expression 接线/清除表达式', () => {
    it('接线 {{student.name}}：表达式生效且值字段镜像原文，属性读取立即反映', async () => {
        const { session, mock, handle } = await mountWriteSession()
        const fresh = await currentDocVersion(mock)

        const result = parseResultText(
            await mock.registered
                .get('set_layer_expression')!
                .execute({ docVersion: fresh, path: 'layers/1', expression: '{{student.name}}' }, callContext()),
        )
        expect(result).toMatchObject({ ok: true, path: 'layers/1', expression: '{{student.name}}' })
        expect(result.docVersion).toBe(fresh + 1)

        // 内核标记语义：值字段恒镜像表达式原文（Text.text）
        const layer = session.store.doc!.layers[1] as { expression: string | null; text: string }
        expect(layer.expression).toBe('{{student.name}}')
        expect(layer.text).toBe('{{student.name}}')

        const detail = parseResultText(
            await mock.registered.get('get_layer_detail')!.execute({ path: 'layers/1' }, callContext()),
        )
        expect((detail.layer as { expression: string }).expression).toBe('{{student.name}}')
        await handle.stop()
    })

    it('置 null 清除：还原静态文本（值字段保持现值退字面）', async () => {
        const { session, mock, handle } = await mountWriteSession()
        const wireVersion = await currentDocVersion(mock)
        await mock.registered
            .get('set_layer_expression')!
            .execute({ docVersion: wireVersion, path: 'layers/1', expression: '{{student.name}}' }, callContext())
        const wired = await currentDocVersion(mock)

        const result = parseResultText(
            await mock.registered
                .get('set_layer_expression')!
                .execute({ docVersion: wired, path: 'layers/1', expression: null }, callContext()),
        )
        expect(result).toMatchObject({ ok: true, path: 'layers/1', expression: null })
        const layer = session.store.doc!.layers[1] as { expression: string | null; text: string }
        expect(layer.expression).toBeNull()
        expect(layer.text, '清除后静态文本 = 接线期间的镜像值').toBe('{{student.name}}')
        await handle.stop()
    })

    it('FR-6：单次 set_layer_expression 恰一步历史，undo 一次解除接线', async () => {
        const { session, mock, handle } = await mountWriteSession()
        const fresh = await currentDocVersion(mock)
        const stepsBefore = session.store.history.length

        await mock.registered
            .get('set_layer_expression')!
            .execute({ docVersion: fresh, path: 'layers/1', expression: '{{student.name}}' }, callContext())
        expect(session.store.history.length - stepsBefore, '单次写调用恰一步历史').toBe(1)

        session.undo()
        const layer = session.store.doc!.layers[1] as { expression: string | null }
        expect(layer.expression).toBeNull()
        await handle.stop()
    })

    it('非内容层（表格）返回可自纠错误，文档与版本不变（内核对表静默空转，工具层先行拦下）', async () => {
        const session = makeSession([createTemplateTable({ rowsPath: 'rows' })])
        const mock = new MockAdapter()
        const handle = await startAgentTools(session, { adapters: [mock] })
        const fresh = await currentDocVersion(mock)
        const docBefore = JSON.stringify(session.store.doc)
        const versionBefore = await currentDocVersion(mock)

        const text = (
            await mock.registered
                .get('set_layer_expression')!
                .execute({ docVersion: fresh, path: 'layers/0', expression: '{{student.name}}' }, callContext())
        ).content[0]!.text
        expect(text).toMatch(/不支持.*表达式|内容层/)
        expect(JSON.stringify(session.store.doc)).toBe(docBefore)
        expect(await currentDocVersion(mock)).toBe(versionBefore)
        await handle.stop()
    })

    it('expression 既非字符串也非 null 返回可自纠错误，文档不变', async () => {
        const { session, mock, handle } = await mountWriteSession()
        const fresh = await currentDocVersion(mock)
        const docBefore = JSON.stringify(session.store.doc)
        const versionBefore = await currentDocVersion(mock)

        const text = (
            await mock.registered
                .get('set_layer_expression')!
                .execute({ docVersion: fresh, path: 'layers/1', expression: 42 }, callContext())
        ).content[0]!.text
        expect(text).toMatch(/expression/)
        expect(JSON.stringify(session.store.doc)).toBe(docBefore)
        expect(await currentDocVersion(mock)).toBe(versionBefore)
        await handle.stop()
    })
})

describe('0002 评审②收口：空对象分支节点不当叶子入列', () => {
    it('type:object 无 properties 的分支节点跳过（与数组节点同口径），兄弟标量照常入列', async () => {
        const session = makeSession([textLayerFixture({ name: '姓名' })])
        session.setDataSourceSchema({
            type: 'object',
            properties: {
                name: { type: 'string', description: '姓名' },
                metadata: { type: 'object', description: '无字段的空分支' },
                nested: { type: 'object', properties: { city: { type: 'string', description: '城市' } } },
            },
        })
        const mock = new MockAdapter()
        const handle = await startAgentTools(session, { adapters: [mock] })

        const fields = parseResultText(await mock.registered.get('get_datasource_fields')!.execute({}, callContext()))
        const paths = (fields.fields as { path: string }[]).map((f) => f.path)
        expect(paths, '空对象分支不入列（引用它渲染空白，如同数组）').not.toContain('metadata')
        expect(paths).toContain('name')
        expect(paths).toContain('nested.city')
        await handle.stop()
    })
})
