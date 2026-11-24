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
import type { AgentBridgeAdapter, SaveTemplateOutcome, ToolDescriptor, ToolResult } from './types'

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
    overrides: {
        name?: string
        text?: string
        expression?: string | null
        font?: string
        fontSize?: number
    } = {},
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
        font: overrides.font ?? '',
        fontSize: overrides.fontSize ?? 16,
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
        const docBefore = JSON.stringify(session.store.doc)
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

        // 无部分写入：文档指纹与其余结构断言（层数/名单/历史/版本）全保持调用前状态
        expect(JSON.stringify(session.store.doc)).toBe(docBefore)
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

// ---- 批量与撤销（票 0004：FR-5）----

/** FR-5 会话：底图 + 3 字体字号各异的文本层（标题/姓名/电话）——批量目标面。
 *  文档层序 [底图, 标题, 姓名, 电话] → 视觉序（find_layers 同序）layers/3,2,1。 */
async function mountBatchSession() {
    const session = makeSession([
        imageLayerFixture(),
        textLayerFixture({ name: '标题', font: '宋体', fontSize: 16 }),
        textLayerFixture({ name: '姓名', font: '黑体', fontSize: 20 }),
        textLayerFixture({ name: '电话', font: '楷体', fontSize: 24 }),
    ])
    const mock = new MockAdapter()
    const handle = await startAgentTools(session, { adapters: [mock] })
    return { session, mock, handle }
}

/** 文本层字面读口（期望独立来源：直接对夹具字面量断言） */
function textOf(session: EditorSession, index: number): TextLayer {
    return session.store.doc!.layers[index] as TextLayer
}

describe('FR-5 批量：batch_update_layers 条件选层单事务生效', () => {
    it('3 文本层字体字号各异：selector+updates+layout 一次调用全部生效、单事务恰一步、undo 工具一步全回退', async () => {
        const { session, mock, handle } = await mountBatchSession()
        const fresh = await currentDocVersion(mock)
        const stepsBefore = session.store.history.length

        const batch = mock.registered.get('batch_update_layers')
        expect(batch, 'batch_update_layers 应已注册').toBeDefined()
        const result = parseResultText(
            await batch!.execute(
                {
                    docVersion: fresh,
                    selector: { type: 'TextLayer' },
                    updates: [
                        { key: 'font', value: '思源黑体' },
                        { key: 'fontSize', value: 24 },
                    ],
                    layout: { anchor: 'bottom' },
                },
                callContext(),
            ),
        )
        expect(result).toMatchObject({
            ok: true,
            updated: 3,
            paths: ['layers/3', 'layers/2', 'layers/1'],
        })
        // mergeKey 合并的是 undo 栈步（恰一步）；docVersion 是每已提交事务计数——
        // 批量内逐写提交各 +1（本例 8 个有效写：电话层 fontSize 24→24 无 patch 不计）。
        // FR-7 连续性由结果回显的 docVersion 保证：回显 = 权威当前版本。
        expect(result.docVersion).toBe(await currentDocVersion(mock))
        expect(result.docVersion).toBeGreaterThan(fresh)

        // 全部命中层生效：字体字号统一 + 布局锚点统一；底图（图片层）不受波及
        for (const index of [1, 2, 3]) {
            expect(textOf(session, index).font).toBe('思源黑体')
            expect(textOf(session, index).fontSize).toBe(24)
            expect(textOf(session, index).position.anchor).toBe('bottom')
        }
        expect(textOf(session, 0).position.anchor).toBe('top-left')

        // 单事务合并：一次调用 = undo 栈恰一步（mergeKey agent:batch 合并语义）
        expect(session.store.history.length - stepsBefore, '批量多次写合并为恰一步').toBe(1)

        // undo 一步全部回退（经 undo 工具公共面——历史导航同缝验证合并步整体可撤）
        const undoResult = parseResultText(
            await mock.registered.get('undo')!.execute({}, callContext()),
        )
        expect(undoResult).toMatchObject({ ok: true, applied: true, canUndo: false, canRedo: true })
        expect(textOf(session, 1)).toMatchObject({ font: '宋体', fontSize: 16 })
        expect(textOf(session, 2)).toMatchObject({ font: '黑体', fontSize: 20 })
        expect(textOf(session, 3)).toMatchObject({ font: '楷体', fontSize: 24 })
        expect(textOf(session, 1).position.anchor).toBe('top-left')
        expect(session.store.history.length).toBe(stepsBefore)
        await handle.stop()
    })

    it('FR-6：连续两次 batch 调用各成一步（mergeKey 调用末闭合），undo 工具一次只回退最后一次', async () => {
        const { session, mock, handle } = await mountBatchSession()
        const fresh = await currentDocVersion(mock)
        const stepsBefore = session.store.history.length

        // 第一次：改「标题」字体（1 个有效写 = 1 事务 = 1 步）
        const first = parseResultText(
            await mock.registered
                .get('batch_update_layers')!
                .execute(
                    {
                        docVersion: fresh,
                        selector: { nameIncludes: '标题' },
                        updates: [{ key: 'font', value: '思源黑体' }],
                    },
                    callContext(),
                ),
        )
        expect(first).toMatchObject({ ok: true, updated: 1, paths: ['layers/1'] })

        // 第二次（紧随、无其他事务）：改「姓名」字号（1 个有效写 = 再 1 步）
        const second = parseResultText(
            await mock.registered
                .get('batch_update_layers')!
                .execute(
                    {
                        docVersion: first.docVersion as number,
                        selector: { nameIncludes: '姓名' },
                        updates: [{ key: 'fontSize', value: 22 }],
                    },
                    callContext(),
                ),
        )
        expect(second).toMatchObject({ ok: true, updated: 1, paths: ['layers/2'] })

        // 两次独立调用 = undo 栈恰 +2（mergeKey 调用末闭合，不跨调用残留合并会话）
        expect(session.store.history.length - stepsBefore, '两次调用各成一步').toBe(2)

        // undo 工具一次只回退第二次调用：姓名字号还原、标题字体保持新值
        await mock.registered.get('undo')!.execute({}, callContext())
        expect((session.store.doc!.layers[2] as { fontSize: number }).fontSize).toBe(20)
        expect((session.store.doc!.layers[1] as { font: string }).font).toBe('思源黑体')

        // 再撤一次回退第一次调用
        await mock.registered.get('undo')!.execute({}, callContext())
        expect((session.store.doc!.layers[1] as { font: string }).font).toBe('宋体')
        expect(session.store.history.length).toBe(stepsBefore)
        await handle.stop()
    })

    it('selector 空匹配返回 0 层更新：undo 栈与文档指纹零变更（不产生空事务）', async () => {
        const { session, mock, handle } = await mountBatchSession()
        const fresh = await currentDocVersion(mock)
        const stepsBefore = session.store.history.length
        const docBefore = JSON.stringify(session.store.doc)

        const result = parseResultText(
            await mock.registered
                .get('batch_update_layers')!
                .execute(
                    {
                        docVersion: fresh,
                        selector: { nameIncludes: '不存在' },
                        updates: [{ key: 'fontSize', value: 24 }],
                    },
                    callContext(),
                ),
        )
        expect(result).toMatchObject({ ok: true, updated: 0, paths: [] })
        expect(result.docVersion).toBe(fresh)
        expect(session.store.history.length).toBe(stepsBefore)
        expect(JSON.stringify(session.store.doc)).toBe(docBefore)
        await handle.stop()
    })

    it('layout-only（无 updates）逐键统一生效：锚点与 x/y/w/h 写到每个命中层', async () => {
        const { session, mock, handle } = await mountBatchSession()
        const fresh = await currentDocVersion(mock)
        const stepsBefore = session.store.history.length

        const result = parseResultText(
            await mock.registered
                .get('batch_update_layers')!
                .execute(
                    {
                        docVersion: fresh,
                        selector: { type: 'TextLayer' },
                        updates: [],
                        layout: { anchor: 'top', x: 10, y: 20, w: 150, h: 80 },
                    },
                    callContext(),
                ),
        )
        expect(result).toMatchObject({ ok: true, updated: 3 })
        for (const index of [1, 2, 3]) {
            const layer = textOf(session, index)
            expect(layer.position).toEqual({ anchor: 'top', x: 10, y: 20 })
            expect(layer.shape).toMatchObject({ width: 150, height: 80 })
        }
        expect(session.store.history.length - stepsBefore).toBe(1)
        await handle.stop()
    })

    it('layout 非法（anchor 越九锚点枚举）返回可自纠错误，文档指纹冻结', async () => {
        const { session, mock, handle } = await mountBatchSession()
        const fresh = await currentDocVersion(mock)
        const docBefore = JSON.stringify(session.store.doc)
        const versionBefore = await currentDocVersion(mock)

        const text = (
            await mock.registered
                .get('batch_update_layers')!
                .execute(
                    {
                        docVersion: fresh,
                        selector: { type: 'TextLayer' },
                        updates: [{ key: 'fontSize', value: 24 }],
                        layout: { anchor: 'middle' },
                    },
                    callContext(),
                )
        ).content[0]!.text
        expect(text).toMatch(/layout\.anchor|九锚点/)
        expect(JSON.stringify(session.store.doc)).toBe(docBefore)
        expect(await currentDocVersion(mock)).toBe(versionBefore)
        await handle.stop()
    })

    it('命中层类型缺该键（fontSize 打到图片层）返回可自纠错误并点名层与合法键面，文档冻结', async () => {
        const { session, mock, handle } = await mountBatchSession()
        const fresh = await currentDocVersion(mock)
        const docBefore = JSON.stringify(session.store.doc)
        const versionBefore = await currentDocVersion(mock)

        // '图' 命中底图（ImageLayer）：fontSize 不在图片层样式键面 → 整批拒绝
        const text = (
            await mock.registered
                .get('batch_update_layers')!
                .execute(
                    {
                        docVersion: fresh,
                        selector: { nameIncludes: '图' },
                        updates: [{ key: 'fontSize', value: 24 }],
                    },
                    callContext(),
                )
        ).content[0]!.text
        expect(text).toMatch(/layers\/0.*不支持|不支持字段 "fontSize"/)
        expect(text).toContain('shape.backgroundColor')
        expect(JSON.stringify(session.store.doc)).toBe(docBefore)
        expect(await currentDocVersion(mock)).toBe(versionBefore)
        await handle.stop()
    })

    it('几何键 shape.width 不在样式键面：批量同样拒绝（内核权威：几何不由样式键承载）', async () => {
        const { session, mock, handle } = await mountBatchSession()
        const fresh = await currentDocVersion(mock)
        const docBefore = JSON.stringify(session.store.doc)

        const text = (
            await mock.registered
                .get('batch_update_layers')!
                .execute(
                    {
                        docVersion: fresh,
                        selector: { type: 'TextLayer' },
                        updates: [{ key: 'shape.width', value: 150 }],
                    },
                    callContext(),
                )
        ).content[0]!.text
        expect(text).toMatch(/不支持字段|合法键/)
        expect(JSON.stringify(session.store.doc)).toBe(docBefore)
        await handle.stop()
    })

    it('越界值（fontSize=0）返回可自纠错误，文档与版本不变', async () => {
        const { session, mock, handle } = await mountBatchSession()
        const fresh = await currentDocVersion(mock)
        const docBefore = JSON.stringify(session.store.doc)
        const versionBefore = await currentDocVersion(mock)

        const text = (
            await mock.registered
                .get('batch_update_layers')!
                .execute(
                    {
                        docVersion: fresh,
                        selector: { type: 'TextLayer' },
                        updates: [{ key: 'fontSize', value: 0 }],
                    },
                    callContext(),
                )
        ).content[0]!.text
        expect(text).toMatch(/字号|fontSize/)
        expect(JSON.stringify(session.store.doc)).toBe(docBefore)
        expect(await currentDocVersion(mock)).toBe(versionBefore)
        await handle.stop()
    })

    it('0005 收口①：selector 成员类型不符拒绝（不再静默丢弃放大批量面），文档冻结', async () => {
        const { session, mock, handle } = await mountBatchSession()
        const fresh = await currentDocVersion(mock)
        const docBefore = JSON.stringify(session.store.doc)
        const versionBefore = await currentDocVersion(mock)

        // 静默丢弃的旧行为会把过滤条件架空（如 type:42 被丢弃 → 命中全部文本层），
        // 批量面意外放大——写路径严格半边补齐：成员类型不符返回可自纠拒绝
        for (const [badSelector, expectedField] of [
            [{ type: 42 }, 'selector.type'],
            [{ nameIncludes: 7 }, 'selector.nameIncludes'],
            [{ hasExpression: 'yes' }, 'selector.hasExpression'],
        ] as const) {
            const text = (
                await mock.registered
                    .get('batch_update_layers')!
                    .execute(
                        { docVersion: fresh, selector: badSelector, updates: [{ key: 'fontSize', value: 24 }] },
                        callContext(),
                    )
            ).content[0]!.text
            expect(text, `selector ${JSON.stringify(badSelector)} 应被成员类型校验拒绝`).toContain(expectedField)
            expect(text).toMatch(/应为|请修正/)
            expect(JSON.stringify(session.store.doc), '拒绝即零写入').toBe(docBefore)
        }
        expect(await currentDocVersion(mock)).toBe(versionBefore)
        await handle.stop()
    })

    it('0005 收口②：updates 校验在后位层失败为交错拒绝——前位已过校验层零写入（指纹断言）', async () => {
        // 文档层序 [底图, 标题, 表格, 姓名, 电话] → 大纲视觉序（matched 序）
        // [电话 layers/4, 姓名 layers/3, 表格 layers/2, 标题 layers/1, 底图 layers/0]：
        // 空 selector 命中全部层，fontSize 打到第 3 位（表格，TableLayer 无字体键面）
        // 拒绝——电话/姓名已过校验但必须零写入（校验全过才进写，无交错态）
        const session = makeSession([
            imageLayerFixture(),
            textLayerFixture({ name: '标题', font: '宋体', fontSize: 16 }),
            createTemplateTable({ rowsPath: 'rows' }),
            textLayerFixture({ name: '姓名', font: '黑体', fontSize: 20 }),
            textLayerFixture({ name: '电话', font: '楷体', fontSize: 24 }),
        ])
        const mock = new MockAdapter()
        const handle = await startAgentTools(session, { adapters: [mock] })
        const fresh = await currentDocVersion(mock)
        const docBefore = JSON.stringify(session.store.doc)
        const stepsBefore = session.store.history.length

        const text = (
            await mock.registered
                .get('batch_update_layers')!
                .execute({ docVersion: fresh, selector: {}, updates: [{ key: 'fontSize', value: 24 }] }, callContext())
        ).content[0]!.text
        expect(text).toContain('layers/2')
        expect(text).toMatch(/TableLayer.*不支持字段 "fontSize"|不支持字段 "fontSize".*TableLayer|（TableLayer）不支持字段/)
        // 前位层零写入：文档指纹逐字节不变（电话/姓名的字体字号原样）、undo 栈零步
        expect(JSON.stringify(session.store.doc), '前位已过校验层零写入（无交错态）').toBe(docBefore)
        expect(session.store.history.length).toBe(stepsBefore)
        expect(await currentDocVersion(mock)).toBe(fresh)
        await handle.stop()
    })

    it('FR-7 首闸覆盖批量：过期 docVersion 整批拒绝、文档指纹冻结、无部分写入', async () => {
        const { session, mock, handle } = await mountBatchSession()
        const fresh = await currentDocVersion(mock)
        session.updateSpec(['layers', 1], ['name'], '标题改')
        const current = await currentDocVersion(mock)
        expect(current).toBe(fresh + 1)
        const docBefore = JSON.stringify(session.store.doc)
        const stepsBefore = session.store.history.length

        const text = (
            await mock.registered
                .get('batch_update_layers')!
                .execute(
                    {
                        docVersion: fresh,
                        selector: { type: 'TextLayer' },
                        updates: [{ key: 'fontSize', value: 24 }],
                        layout: { anchor: 'bottom' },
                    },
                    callContext(),
                )
        ).content[0]!.text
        expect(text).toMatch(/拒绝/)
        expect(text).toContain(`docVersion=${current}`)
        expect(text).toMatch(/get_template_overview/)
        expect(JSON.stringify(session.store.doc)).toBe(docBefore)
        expect(session.store.history.length).toBe(stepsBefore)
        expect(await currentDocVersion(mock)).toBe(current)
        await handle.stop()
    })
})

describe('FR-5 前置：undo / redo 工具（executeShortcut 分派，弱副作用）', () => {
    it('undo 工具撤销最近一步写：applied:true、可撤销性状态翻转、属性还原、版本前进', async () => {
        const { session, mock, handle } = await mountWriteSession()
        const fresh = await currentDocVersion(mock)
        await mock.registered
            .get('update_layer_spec')!
            .execute({ docVersion: fresh, path: 'layers/1', key: 'fontSize', value: 32 }, callContext())
        expect((session.store.doc!.layers[1] as { fontSize: number }).fontSize).toBe(32)

        const undo = mock.registered.get('undo')
        expect(undo, 'undo 工具应已注册').toBeDefined()
        const result = parseResultText(await undo!.execute({}, callContext()))
        expect(result).toMatchObject({ ok: true, action: 'undo', applied: true })
        expect(result.canUndo).toBe(false)
        expect(result.canRedo).toBe(true)
        expect(result.docVersion).toBe(fresh + 2)
        expect((session.store.doc!.layers[1] as { fontSize: number }).fontSize).toBe(16)
        await handle.stop()
    })

    it('redo 工具重做最近一次撤销：applied:true、属性复变、可撤销性状态翻转', async () => {
        const { session, mock, handle } = await mountWriteSession()
        const fresh = await currentDocVersion(mock)
        await mock.registered
            .get('update_layer_spec')!
            .execute({ docVersion: fresh, path: 'layers/1', key: 'fontSize', value: 32 }, callContext())
        await mock.registered.get('undo')!.execute({}, callContext())

        const redo = mock.registered.get('redo')
        expect(redo, 'redo 工具应已注册').toBeDefined()
        const result = parseResultText(await redo!.execute({}, callContext()))
        expect(result).toMatchObject({ ok: true, action: 'redo', applied: true })
        expect(result.canUndo).toBe(true)
        expect(result.canRedo).toBe(false)
        expect(result.docVersion).toBe(fresh + 3)
        expect((session.store.doc!.layers[1] as { fontSize: number }).fontSize).toBe(32)
        await handle.stop()
    })

    it('空栈 undo 为无操作：applied:false、文档指纹与版本零变更（无参弱副作用契约）', async () => {
        const { session, mock, handle } = await mountWriteSession()
        const versionBefore = await currentDocVersion(mock)
        const docBefore = JSON.stringify(session.store.doc)
        const undo = mock.registered.get('undo')!
        expect(undo.annotations?.readOnlyHint, 'undo 有副作用不得声明只读').not.toBe(true)

        const result = parseResultText(await undo.execute({}, callContext()))
        expect(result).toMatchObject({ ok: false, action: 'undo', applied: false, canUndo: false, canRedo: false })
        expect(result.docVersion).toBe(versionBefore)
        expect(JSON.stringify(session.store.doc)).toBe(docBefore)
        await handle.stop()
    })
})

describe('0003 评审①②收口：描述键面对齐 + padding/border 子键严格校验', () => {
    it('update_layer_spec 描述不再广告样式键面之外的几何键（shape.width 移出合同面）', async () => {
        const { mock, handle } = await mountWriteSession()
        const tool = mock.registered.get('update_layer_spec')!
        expect(tool.description).not.toContain('shape.width')
        expect(tool.description).toContain('fontSize')
        await handle.stop()
    })

    it('shape.padding 畸形子键返回可自纠错误不落库；合法四边对象生效', async () => {
        const { session, mock, handle } = await mountWriteSession()
        const fresh = await currentDocVersion(mock)
        const docBefore = JSON.stringify(session.store.doc)

        for (const bad of [
            { top: '8', bottom: 0, left: 0, right: 0 },
            { top: 8, bottom: 0, left: 0 },
            { top: 8, bottom: 0, left: 0, right: 0, junk: 1 },
        ]) {
            const text = (
                await mock.registered
                    .get('update_layer_spec')!
                    .execute({ docVersion: fresh, path: 'layers/1', key: 'shape.padding', value: bad }, callContext())
            ).content[0]!.text
            expect(text, `畸形 padding ${JSON.stringify(bad)} 应被拒`).toMatch(/shape\.padding|内边距/)
            expect(JSON.stringify(session.store.doc), '畸形 padding 文档零变更').toBe(docBefore)
        }

        const result = parseResultText(
            await mock.registered
                .get('update_layer_spec')!
                .execute(
                    { docVersion: fresh, path: 'layers/1', key: 'shape.padding', value: { top: 8, bottom: 4, left: 2, right: 2 } },
                    callContext(),
                ),
        )
        expect(result).toMatchObject({ ok: true, key: 'shape.padding' })
        expect((session.store.doc!.layers[1] as TextLayer).shape.padding).toEqual({ top: 8, bottom: 4, left: 2, right: 2 })
        await handle.stop()
    })

    it('shape.border 畸形子键返回可自纠错误不落库；合法边框（含全 null 清边）生效', async () => {
        const { session, mock, handle } = await mountWriteSession()
        const fresh = await currentDocVersion(mock)
        const docBefore = JSON.stringify(session.store.doc)

        for (const bad of [
            { top: { width: '2', color: '#000' }, bottom: null, left: null, right: null },
            { top: 8, bottom: null, left: null, right: null },
            { top: { width: 2, color: '#000' }, bottom: null, left: null, right: null, extra: true },
        ]) {
            const text = (
                await mock.registered
                    .get('update_layer_spec')!
                    .execute({ docVersion: fresh, path: 'layers/1', key: 'shape.border', value: bad }, callContext())
            ).content[0]!.text
            expect(text, `畸形 border ${JSON.stringify(bad)} 应被拒`).toMatch(/shape\.border|边框/)
            expect(JSON.stringify(session.store.doc), '畸形 border 文档零变更').toBe(docBefore)
        }

        const result = parseResultText(
            await mock.registered
                .get('update_layer_spec')!
                .execute(
                    {
                        docVersion: fresh,
                        path: 'layers/1',
                        key: 'shape.border',
                        value: { top: { width: 2, color: '#000000' }, bottom: null, left: null, right: null },
                    },
                    callContext(),
                ),
        )
        expect(result).toMatchObject({ ok: true, key: 'shape.border' })
        expect((session.store.doc!.layers[1] as TextLayer).shape.border).toEqual({
            top: { width: 2, color: '#000000' },
            bottom: null,
            left: null,
            right: null,
        })
        await handle.stop()
    })
})

// ---- 生命周期（票 0005：FR-8 save_template 强制确认 + 条件化注册）----

/** 宿主保存编排受控替身（FR-8 注入面）：预设 outcome + 调用计数，期望值独立来源 */
function saveOrchestrationDouble(outcome: SaveTemplateOutcome): {
    save: () => Promise<SaveTemplateOutcome>
    calls: () => number
} {
    let calls = 0
    return {
        save: async () => {
            calls += 1
            return outcome
        },
        calls: () => calls,
    }
}

/** FR-8 会话：底图 + 文本层（挂载时有文档态）+ 接线好的保存编排替身。
 *  「打开且已保存过」语义由替身预设的落库凭据（templateId/updatedAt）承载。 */
async function mountSaveSession(outcome: SaveTemplateOutcome) {
    const session = makeSession([imageLayerFixture(), textLayerFixture({ name: '姓名' })])
    const save = saveOrchestrationDouble(outcome)
    const mock = new MockAdapter()
    const handle = await startAgentTools(session, { adapters: [mock], saveTemplate: save.save })
    return { session, save, mock, handle }
}

describe('FR-8 生命周期：save_template 走宿主保存编排（consequentialHint 强确认）', () => {
    it('保存成功：调用宿主编排替身（全量 PUT 语义），返回模板 id/updatedAt 落库凭据与 docVersion 摘要', async () => {
        const { save, mock, handle } = await mountSaveSession({
            ok: true,
            templateId: 3,
            updatedAt: '2026-11-24T12:00:00.000Z',
        })
        const tool = mock.registered.get('save_template')
        expect(tool, '有文档 + 宿主已接线：save_template 应已注册').toBeDefined()
        // 强制确认语义（FR-8）：重大动作由浏览器中介呈现确认框——consequentialHint:true，
        // 且不得声明只读
        expect(tool!.annotations?.consequentialHint).toBe(true)
        expect(tool!.annotations?.readOnlyHint).not.toBe(true)

        const versionBefore = await currentDocVersion(mock)
        const result = parseResultText(await tool!.execute({}, callContext()))
        expect(save.calls(), '保存编排应被调用恰一次').toBe(1)
        // 期望值 = 替身预设字面量（独立来源），非实现算出
        expect(result).toMatchObject({
            ok: true,
            saved: true,
            templateId: 3,
            updatedAt: '2026-11-24T12:00:00.000Z',
        })
        // 保存非文档写：docVersion 不变（无凭据收取、无 stale 闸——判定见描述符注释）
        expect(result.docVersion).toBe(versionBefore)
        await handle.stop()
    })

    it('保存编排 IO 失败：返回失败原因，文档指纹、undo 栈与 docVersion 全冻结（无部分写入）', async () => {
        const { session, save, mock, handle } = await mountSaveSession({
            ok: false,
            reason: '网络超时（模拟）',
        })
        const tool = mock.registered.get('save_template')!
        const versionBefore = await currentDocVersion(mock)
        const docBefore = JSON.stringify(session.store.doc)
        const stepsBefore = session.store.history.length

        const result = parseResultText(await tool.execute({}, callContext()))
        expect(save.calls()).toBe(1)
        // 失败原因 = 宿主编排归因的权威文案，原样转发（期望 = 替身预设字面量）
        expect(result).toMatchObject({ ok: false, reason: '网络超时（模拟）' })
        // 本地状态与版本双冻结：文档指纹逐字节不变、无 undo 步、版本镜像不动
        expect(result.docVersion).toBe(versionBefore)
        expect(JSON.stringify(session.store.doc)).toBe(docBefore)
        expect(session.store.history.length).toBe(stepsBefore)
        expect(await currentDocVersion(mock)).toBe(versionBefore)
        await handle.stop()
    })
})

describe('FR-8 条件化注册：save_template 随挂载时文档态/接线态裁剪清单', () => {
    it('无打开模板（文档态半边）：save_template 不在注册清单，工具面回 10 个', async () => {
        const session = new EditorSession({ scheduleFrame: nullScheduler })
        const save = saveOrchestrationDouble({ ok: true, templateId: 1, updatedAt: '2026-11-24T00:00:00.000Z' })
        const mock = new MockAdapter()
        const handle = await startAgentTools(session, { adapters: [mock], saveTemplate: save.save })

        expect(mock.registered.has('save_template'), '无打开模板不注册 save_template').toBe(false)
        expect(mock.registered.size, '条件化裁剪后工具面 = 只读 4 + 写 6').toBe(10)
        // 只读面照常注册可用（无文档降级语义不变，票 0002）
        expect(mock.registered.get('get_template_overview')).toBeDefined()
        await handle.stop()
    })

    it('宿主未接线保存编排（依赖半边）：同样不注册（降级不虚设工具）', async () => {
        const session = makeSession([imageLayerFixture()])
        const mock = new MockAdapter()
        const handle = await startAgentTools(session, { adapters: [mock] })

        expect(mock.registered.has('save_template'), '无注入编排不注册 save_template').toBe(false)
        expect(mock.registered.size).toBe(10)
        await handle.stop()
    })
})

describe('0003 评审⑤收口：FR-7 stale 用例补指纹断言与写工具覆盖', () => {
    it('持过期版本提交 update_layer_spec：拒绝、文档指纹冻结、无部分写入', async () => {
        const { session, mock, handle } = await mountWriteSession()
        const fresh = await currentDocVersion(mock)
        session.updateSpec(['layers', 1], ['name'], '日期改')
        const current = await currentDocVersion(mock)
        const docBefore = JSON.stringify(session.store.doc)

        const text = (
            await mock.registered
                .get('update_layer_spec')!
                .execute({ docVersion: fresh, path: 'layers/1', key: 'fontSize', value: 32 }, callContext())
        ).content[0]!.text
        expect(text).toMatch(/拒绝/)
        expect(text).toContain(`docVersion=${current}`)
        expect(JSON.stringify(session.store.doc)).toBe(docBefore)
        expect(await currentDocVersion(mock)).toBe(current)
        await handle.stop()
    })

    it('持过期版本提交 set_layer_expression：拒绝、文档指纹冻结、无部分写入', async () => {
        const { session, mock, handle } = await mountWriteSession()
        const fresh = await currentDocVersion(mock)
        session.updateSpec(['layers', 1], ['name'], '日期改')
        const current = await currentDocVersion(mock)
        const docBefore = JSON.stringify(session.store.doc)

        const text = (
            await mock.registered
                .get('set_layer_expression')!
                .execute({ docVersion: fresh, path: 'layers/1', expression: '{{student.name}}' }, callContext())
        ).content[0]!.text
        expect(text).toMatch(/拒绝/)
        expect(text).toContain(`docVersion=${current}`)
        expect(JSON.stringify(session.store.doc)).toBe(docBefore)
        expect(await currentDocVersion(mock)).toBe(current)
        await handle.stop()
    })
})
