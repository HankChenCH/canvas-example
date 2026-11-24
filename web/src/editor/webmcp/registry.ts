/**
 * 工具描述符表（spec 0001 实现决策 1，调研 §3.1）：execute 闭包只依赖
 * EditorSession 与寻址层（selectors），与任何适配器无关——适配器只广播描述符、
 * 把调用送回 execute。UI 同源（实现决策 7）：execute 读宿主 EditorSession
 * 现有状态（store.doc / store.ui），画布与面板经既有订阅自动同步。
 *
 * 只读面 4 个（票 0001 tracer + 票 0002 补全）：get_template_overview /
 * get_layer_detail / find_layers / get_datasource_fields，全部 readOnlyHint:true
 * 且调用不推进 docVersion；round 1 写面 6 个与 save_template 在票 0003–0005 扩表。
 */
import {
    ANCHORS,
    HORIZONTAL_ALIGNS,
    LAYER_TYPES,
    STYLE_FIELD_KEYS_BY_TYPE,
    VERTICAL_ALIGNS,
    addRootLayerInDraft,
    buildLayerOutline,
    resolveLayer,
    schemaChildEntries,
    type Anchor,
    type EditorSession,
    type ExpressionSchemaNode,
    type Layer,
    type LayerOutlineNode,
    type LayerPath,
    type LayerType,
} from '@hankchen/canvas-editor'

import { formatLayerAddress, parseLayerAddress, staleWriteRejection } from './selectors'
import type { SaveTemplateOrchestration, ToolDescriptor, ToolResult, ToolSurfaceDeps } from './types'

/** 标准化结果快捷构造（本工具面只产单文本段） */
function textResult(text: string): ToolResult {
    return { content: [{ type: 'text', text }] }
}

/** 写工具成功结果：ok 标志 + 落库事实（path/position/docVersion）的 JSON 文本段 */
function writeResult(payload: Record<string, unknown>): ToolResult {
    return textResult(JSON.stringify({ ok: true, ...payload }))
}

/**
 * 写工具新鲜度守卫（FR-7，写面共用首闸）：在任何文档触碰之前校验调用方携带的
 * docVersion——过期即拒绝（返回当前版本与重读指引），文档与版本零变更
 * （无部分写入）。新鲜返回 null 放行（判定与文案出自 selectors.staleWriteRejection）。
 */
function staleGuardRejection(args: Record<string, unknown>, getDocVersion: () => number): string | null {
    return staleWriteRejection(args.docVersion as number, getDocVersion())
}

/** 只读大纲节点 → 机器地址摘要（JSON 友好平铺；无表达式/子树时省键） */
function summarizeOutlineNode(node: LayerOutlineNode): Record<string, unknown> {
    return {
        address: formatLayerAddress(node.path),
        name: node.name,
        type: node.type,
        role: node.role,
        visible: node.visible,
        ...(node.expressionPrefix !== '' ? { expressionPrefix: node.expressionPrefix } : {}),
        ...(node.children.length > 0 ? { children: node.children.map(summarizeOutlineNode) } : {}),
    }
}

/**
 * 当前模板概览 JSON（只读）：画布尺寸与背景（当前页画布，宿主多页编排的
 * 会话态文档）+ 图层大纲摘要 + docVersion。无打开文档时降级 hasDocument:false
 * （只读工具恒可枚举，写工具的「无模板不注册」属写面策略）。
 */
function templateOverviewJson(session: EditorSession, docVersion: number): string {
    const doc = session.store.doc
    if (doc === null) {
        return JSON.stringify({ hasDocument: false, docVersion })
    }
    const outline = buildLayerOutline(doc, session.store.ui.lockedPaths).map(summarizeOutlineNode)
    return JSON.stringify({
        hasDocument: true,
        canvas: { width: doc.width, height: doc.height, background: doc.background },
        layerOutline: outline,
        docVersion,
    })
}

function getTemplateOverviewDescriptor(
    session: EditorSession,
    getDocVersion: () => number,
): ToolDescriptor {
    return {
        name: 'get_template_overview',
        description:
            '读取当前模板概览（只读）：画布尺寸与背景、图层大纲摘要（每层机器地址/名称/类型/可见性/表达式前缀）与当前文档版本 docVersion。后续写操作需携带该版本作新鲜度凭据。',
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true },
        execute: async () => ({
            content: [{ type: 'text', text: templateOverviewJson(session, getDocVersion()) }],
        }),
    }
}

/**
 * 指定图层详情 JSON（只读）：按机器地址解析图层并返回完整 spec（resolveLayer
 * 对文档解析，越界/形态不符返回 null）。地址语法不符与无对应图层是两条独立
 * 失败路径，各自返回可自纠错误描述（点名原地址 + 下一步指引），不报错不断桥。
 */
function getLayerDetailDescriptor(
    session: EditorSession,
    getDocVersion: () => number,
): ToolDescriptor {
    return {
        name: 'get_layer_detail',
        description:
            '读取指定图层的完整 spec（只读）：入参 path 为机器地址（get_template_overview / find_layers 返回的 address），返回该层全部字段与当前 docVersion。',
        inputSchema: {
            type: 'object',
            properties: {
                path: { type: 'string', description: '图层机器地址，如 layers/0 或 layers/1/rows/2/cells/0/content' },
            },
            required: ['path'],
        },
        annotations: { readOnlyHint: true },
        execute: async (args) => {
            const doc = session.store.doc
            if (doc === null) {
                return textResult(JSON.stringify({ hasDocument: false, docVersion: getDocVersion() }))
            }
            const raw = String(args.path)
            const path = parseLayerAddress(raw)
            if (path === null) {
                return textResult(
                    `图层地址语法不符："${raw}"。地址形如 layers/0 或 layers/1/rows/2/…（见 get_template_overview 大纲的 address），请修正后重试。`,
                )
            }
            const layer = resolveLayer(doc, path)
            if (layer === null) {
                return textResult(
                    `图层地址 "${raw}" 在当前模板无对应图层。可调 find_layers 获取有效 path 清单后再试。`,
                )
            }
            return textResult(
                JSON.stringify({
                    hasDocument: true,
                    address: formatLayerAddress(path),
                    docVersion: getDocVersion(),
                    layer,
                }),
            )
        },
    }
}

/** find_layers 过滤条件（三条件同时提供按 AND 收敛；未提供的条件不过滤） */
interface LayerFilter {
    type?: string
    nameIncludes?: string
    hasExpression?: boolean
}

function matchesLayerFilter(node: LayerOutlineNode, filter: LayerFilter): boolean {
    if (filter.type !== undefined && node.type !== filter.type) return false
    if (filter.nameIncludes !== undefined && !node.name.includes(filter.nameIncludes)) return false
    if (filter.hasExpression !== undefined && (node.expressionPrefix !== '') !== filter.hasExpression) return false
    return true
}

/** 大纲树按条件过滤，收集命中节点（文档声明序）——地址与路径两种投影共用 */
function collectLayerEntries(
    outline: readonly LayerOutlineNode[],
    filter: LayerFilter,
): { path: LayerPath; node: LayerOutlineNode }[] {
    const entries: { path: LayerPath; node: LayerOutlineNode }[] = []
    const walk = (node: LayerOutlineNode): void => {
        if (matchesLayerFilter(node, filter)) entries.push({ path: node.path, node })
        node.children.forEach(walk)
    }
    outline.forEach(walk)
    return entries
}

/** 大纲树按条件过滤，收集命中节点的机器地址（文档声明序） */
function collectLayerAddresses(outline: readonly LayerOutlineNode[], filter: LayerFilter): string[] {
    return collectLayerEntries(outline, filter).map((entry) => formatLayerAddress(entry.path))
}

/** find_layers 过滤入参 → 领域过滤条件（桥已宽松校验声明类型，此处只收敛键面） */
function layerFilterOf(args: Record<string, unknown>): LayerFilter {
    return {
        ...(typeof args.type === 'string' ? { type: args.type } : {}),
        ...(typeof args.nameIncludes === 'string' ? { nameIncludes: args.nameIncludes } : {}),
        ...(typeof args.hasExpression === 'boolean' ? { hasExpression: args.hasExpression } : {}),
    }
}

function findLayersDescriptor(session: EditorSession, getDocVersion: () => number): ToolDescriptor {
    return {
        name: 'find_layers',
        description:
            '按条件过滤图层大纲并返回命中层的机器地址清单（只读）：type 按图层类型、nameIncludes 按名称含子串、hasExpression 按是否接线 {{表达式}}；多条件 AND 收敛，空匹配返回空清单（非错误）。',
        inputSchema: {
            type: 'object',
            properties: {
                type: {
                    type: 'string',
                    enum: LAYER_TYPES,
                    description: '按图层类型过滤（内核 LAYER_TYPES 注册表值，同概览大纲的 type 字段）',
                },
                nameIncludes: { type: 'string', description: '按名称含子串过滤' },
                hasExpression: { type: 'boolean', description: 'true=仅含 {{表达式}} 的图层；false=仅不含' },
            },
        },
        annotations: { readOnlyHint: true },
        execute: async (args) => {
            const doc = session.store.doc
            if (doc === null) {
                return textResult(
                    JSON.stringify({ hasDocument: false, count: 0, paths: [], docVersion: getDocVersion() }),
                )
            }
            const outline = buildLayerOutline(doc, session.store.ui.lockedPaths)
            const paths = collectLayerAddresses(outline, layerFilterOf(args))
            return textResult(
                JSON.stringify({ hasDocument: true, count: paths.length, paths, docVersion: getDocVersion() }),
            )
        },
    }
}

/** 数据源字段清单条目（JSON 友好平铺；未声明 type/description/format 时省键） */
interface DataSourceFieldEntry {
    path: string
    type?: string
    description?: string
    format?: string
}

/**
 * 数组节点判定（内核 D9 口径：type 声明为 array 或声明了 items）：数组收敛为
 * 叶子不入列——具名段下钻数组在求值器是静默空串，字段清单不得怂恿智能体写
 * 渲染为空白的表达式。
 */
function isArraySchemaNode(node: ExpressionSchemaNode): boolean {
    return node.type === 'array' || node.items !== undefined
}

/** 空对象分支节点判定（type:object 且无 properties）：分支命名空间不是叶子字段 */
function isEmptyObjectSchemaNode(node: ExpressionSchemaNode): boolean {
    return node.type === 'object' && schemaChildEntries(node).entries.length === 0
}

/**
 * 数据源 schema 形状树 → 点路径字段清单：复用内核 schemaChildEntries 一层下钻
 * 原语（声明序；数组节点收敛叶子），分支节点递归平铺、叶子节点入列——点路径
 * 即表达式可引用的字段名（FR-4 接线 {{student.name}} 的同一种写法）。
 */
function flattenSchemaFields(
    node: ExpressionSchemaNode,
    prefix: string,
    fields: DataSourceFieldEntry[],
): DataSourceFieldEntry[] {
    for (const entry of schemaChildEntries(node).entries) {
        const path = prefix === '' ? entry.key : `${prefix}.${entry.key}`
        if (isArraySchemaNode(entry.node)) continue
        // 空对象分支节点与数组同口径跳过（0002 评审②）：引用分支节点本身在求值器
        // 渲染空白，字段清单不得怂恿智能体写渲染为空白的表达式
        if (isEmptyObjectSchemaNode(entry.node)) continue
        if (schemaChildEntries(entry.node).entries.length === 0) {
            fields.push({
                path,
                ...(entry.node.type !== undefined ? { type: entry.node.type } : {}),
                ...(entry.node.description !== undefined ? { description: entry.node.description } : {}),
                ...(entry.node.format !== undefined ? { format: entry.node.format } : {}),
            })
        } else {
            flattenSchemaFields(entry.node, path, fields)
        }
    }
    return fields
}

/**
 * 绑定数据源的字段清单（只读）：读会话态 schema 声明（宿主经
 * setDataSourceSchema 注入，UI 同源）。未绑定/注入被拒（声明为 null）返回空
 * 清单 + 提示文本，不报错（票面验收标准第 2 条）。
 */
function getDatasourceFieldsDescriptor(session: EditorSession, getDocVersion: () => number): ToolDescriptor {
    return {
        name: 'get_datasource_fields',
        description:
            '读取当前模板绑定数据源的字段清单（只读）：每条含点路径 path（表达式 {{字段}} 的引用名）、类型 type、可选 description/format。未绑定数据源返回空清单与提示（非错误）。',
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true },
        execute: async () => {
            const schema = session.store.ui.dataSourceSchema
            if (schema === null) {
                return textResult(
                    JSON.stringify({
                        bound: false,
                        count: 0,
                        fields: [],
                        hint: '当前模板未绑定数据源：字段清单为空。可在编辑器数据源抽屉绑定数据源后重试。',
                        docVersion: getDocVersion(),
                    }),
                )
            }
            const fields = flattenSchemaFields(schema, '', [])
            return textResult(
                JSON.stringify({ bound: true, count: fields.length, fields, docVersion: getDocVersion() }),
            )
        },
    }
}

/** add_layer 可选尺寸校验：新层须可见可命中（内核 0×0 无法命中/抓取），正整数 */
function invalidSizeRejection(value: unknown, label: string): string | null {
    if (value === undefined) return null
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
        return `参数 ${label} 应为正整数像素（内核缺省形态 200×60，新层须可见可命中），收到 ${describeArgValue(value)}。请修正后重试。`
    }
    return null
}

/** 写工具错误描述里的人类可读值型（与桥 describeValue 同形，本文件内独立小帮手） */
function describeArgValue(value: unknown): string {
    if (value === null) return 'null'
    if (Array.isArray(value)) return 'array'
    return typeof value
}

/**
 * 新增文本图层（写，round 1 限文本类）：单事务 = 一步撤销（transact + 内核
 * addRootLayerInDraft——置顶 priority = min−1、push 数组尾，与面板「新增」
 * 同管线），落位 = 九锚点 + x/y 偏移（内核 Position {anchor,x,y} 语义：盒左上
 * = 锚点偏移 + 偏移量），可选 width/height 覆盖缺省形态。落库后自动选中新层
 * （面板新增同 UX），返回新 path。须携带 docVersion 新鲜度凭据。
 */
function addLayerDescriptor(session: EditorSession, getDocVersion: () => number): ToolDescriptor {
    return {
        name: 'add_layer',
        description:
            '新增文本图层（写）：type round 1 仅支持文本层 TextLayer；anchor 为九锚点（相对画布定位），x/y 为自锚点的像素偏移；可选 width/height 覆盖缺省尺寸 200×60。单事务落库 = 一步撤销；须携带 docVersion（get_template_overview 返回的当前版本），过期将被拒绝。返回新图层 path。',
        inputSchema: {
            type: 'object',
            properties: {
                docVersion: { type: 'number', description: '新鲜度凭据：最近一次读取概览时的 docVersion' },
                type: { type: 'string', enum: ['TextLayer'], description: '图层类型（round 1 仅文本层）' },
                name: { type: 'string', description: '图层名（缺省空串）' },
                anchor: { type: 'string', enum: ANCHORS, description: '九锚点定位锚' },
                x: { type: 'number', description: '自锚点的水平偏移（缺省 0）' },
                y: { type: 'number', description: '自锚点的垂直偏移（缺省 0）' },
                width: { type: 'number', description: '可选宽度（正整数像素，缺省 200）' },
                height: { type: 'number', description: '可选高度（正整数像素，缺省 60）' },
            },
            required: ['docVersion', 'type', 'anchor'],
        },
        execute: async (args) => {
            const stale = staleGuardRejection(args, getDocVersion)
            if (stale !== null) return textResult(stale)
            const doc = session.store.doc
            if (doc === null) {
                return textResult('当前无打开模板，无法新增图层。请先打开模板后重试。')
            }
            const sizeRejection = invalidSizeRejection(args.width, 'width') ?? invalidSizeRejection(args.height, 'height')
            if (sizeRejection !== null) return textResult(sizeRejection)
            const position: { anchor: Anchor; x: number; y: number } = {
                anchor: args.anchor as Anchor,
                x: typeof args.x === 'number' ? args.x : 0,
                y: typeof args.y === 'number' ? args.y : 0,
            }
            const name = typeof args.name === 'string' ? args.name : ''
            const width = args.width as number | undefined
            const height = args.height as number | undefined

            let newIndex = -1
            session.store.transact((draft) => {
                newIndex = addRootLayerInDraft(draft, args.type as LayerType)
                const layer = draft.layers[newIndex]!
                layer.name = name
                layer.position = position
                if (width !== undefined) layer.shape.width = width
                if (height !== undefined) layer.shape.height = height
            })
            session.setSelection(['layers', newIndex])
            return writeResult({
                path: formatLayerAddress(['layers', newIndex]),
                name,
                type: args.type,
                position,
                docVersion: getDocVersion(),
            })
        },
    }
}

// ---- update_layer_spec：逐字段改属性（键面白名单 + 值域策略）----

/** 字段值策略（内核 updateSpec 透传，取值策略由注册表层负责——spec 实现决策 5）。
 *  值域权威 = editor-vue 属性面板 fieldSchema（fontSize 正整数≥1、lineHeight≥0、
 *  align 用内核领域常量）与内核领域类型（Padding 四边有限数、Border 四边
 *  BorderSide|null，0003 评审②子键严格形态）。几何键 position/shape.width/height
 *  不在内核样式键面（几何不由样式键承载），故无策略条目——尺寸经 add_layer 与
 *  batch_update_layers 的 layout 承载。 */
type FieldValuePolicy =
    | { kind: 'int'; min?: number }
    | { kind: 'number'; min?: number }
    | { kind: 'enum'; domain: readonly string[] }
    | { kind: 'boolean' }
    | { kind: 'string' }
    | { kind: 'nullableString' }
    | { kind: 'padding' }
    | { kind: 'border' }

/** 内边距/边框的四边键（内核 Padding/Border 严格形态的键面） */
const BORDER_SIDES = ['top', 'bottom', 'left', 'right'] as const

/** 点串键 → 值策略（覆盖当前内核样式键面的全部键；新增键未入表则放行给内核） */
const FIELD_VALUE_POLICIES: Readonly<Record<string, FieldValuePolicy>> = {
    fontSize: { kind: 'int', min: 1 },
    angle: { kind: 'int' },
    'shape.lineHeight': { kind: 'number', min: 0 },
    'align.horizontal': { kind: 'enum', domain: HORIZONTAL_ALIGNS },
    'align.vertical': { kind: 'enum', domain: VERTICAL_ALIGNS },
    autowrap: { kind: 'boolean' },
    font: { kind: 'string' },
    fontColor: { kind: 'string' },
    'shape.backgroundColor': { kind: 'nullableString' },
    'shape.padding': { kind: 'padding' },
    'shape.border': { kind: 'border' },
}

/** 值对策略的越界判定（违规返回可自纠文案，合规返回 null） */
function valuePolicyRejection(key: string, value: unknown): string | null {
    const policy = FIELD_VALUE_POLICIES[key]
    if (policy === undefined) return null
    const label = FIELD_LABELS[key] ?? key
    switch (policy.kind) {
        case 'int':
            if (typeof value !== 'number' || !Number.isInteger(value) || (policy.min !== undefined && value < policy.min)) {
                return `字段 ${key}（${label}）应为整数${policy.min !== undefined ? `且 ≥ ${policy.min}` : ''}，收到 ${describeArgValue(value)}。请修正后重试。`
            }
            return null
        case 'number':
            if (typeof value !== 'number' || !Number.isFinite(value) || (policy.min !== undefined && value < policy.min)) {
                return `字段 ${key}（${label}）应为有限数值${policy.min !== undefined ? `且 ≥ ${policy.min}` : ''}，收到 ${describeArgValue(value)}。请修正后重试。`
            }
            return null
        case 'enum':
            if (typeof value !== 'string' || !policy.domain.includes(value)) {
                return `字段 ${key}（${label}）应为 ${policy.domain.join(' | ')} 之一，收到 ${describeArgValue(value)}。请修正后重试。`
            }
            return null
        case 'boolean':
            if (typeof value !== 'boolean') {
                return `字段 ${key}（${label}）应为布尔值，收到 ${describeArgValue(value)}。请修正后重试。`
            }
            return null
        case 'string':
            if (typeof value !== 'string') {
                return `字段 ${key}（${label}）应为字符串，收到 ${describeArgValue(value)}。请修正后重试。`
            }
            return null
        case 'nullableString':
            if (value !== null && typeof value !== 'string') {
                return `字段 ${key}（${label}）应为颜色串或 null（清除），收到 ${describeArgValue(value)}。请修正后重试。`
            }
            return null
        case 'padding': {
            // 内核 Padding 严格形态：恰含四边、每边有限数值（畸形子键不落库，
            // 0003 评审②——NaN 进排版算术将静默传播）
            if (typeof value !== 'object' || value === null || Array.isArray(value)) {
                return `字段 ${key}（${label}）应为恰含四边的对象 {top,bottom,left,right}（每边有限数值），收到 ${describeArgValue(value)}。请修正后重试。`
            }
            const sides = value as Record<string, unknown>
            for (const side of BORDER_SIDES) {
                const sideValue = sides[side]
                if (typeof sideValue !== 'number' || !Number.isFinite(sideValue)) {
                    return `字段 ${key}（${label}）的 ${side} 边应为有限数值，收到 ${describeArgValue(sideValue)}。四边形态 {top,bottom,left,right}；可用 get_layer_detail 读取现值后改。`
                }
            }
            const extra = Object.keys(sides).find((side) => !BORDER_SIDES.includes(side as (typeof BORDER_SIDES)[number]))
            if (extra !== undefined) {
                return `字段 ${key}（${label}）只接受四边键 top/bottom/left/right，收到多余键 "${extra}"。请修正后重试。`
            }
            return null
        }
        case 'border': {
            // 内核 Border 严格形态：四边各为 BorderSide{width 整数,color} 或 null
            if (typeof value !== 'object' || value === null || Array.isArray(value)) {
                return `字段 ${key}（${label}）应为恰含四边的对象，每边为 {width,color} 或 null（无边框），收到 ${describeArgValue(value)}。请修正后重试。`
            }
            const sides = value as Record<string, unknown>
            for (const side of BORDER_SIDES) {
                const sideValue = sides[side]
                if (sideValue === null) continue
                if (typeof sideValue !== 'object' || Array.isArray(sideValue)) {
                    return `字段 ${key}（${label}）的 ${side} 边应为边框对象 {width,color} 或 null（无边框），收到 ${describeArgValue(sideValue)}。请修正后重试。`
                }
                const edge = sideValue as Record<string, unknown>
                const shapeError =
                    typeof edge.width !== 'number' || !Number.isInteger(edge.width)
                        ? `width 应为整数像素，收到 ${describeArgValue(edge.width)}`
                        : typeof edge.color !== 'string'
                          ? `color 应为颜色串，收到 ${describeArgValue(edge.color)}`
                          : null
                if (shapeError !== null) {
                    return `字段 ${key}（${label}）的 ${side} 边形态不符：${shapeError}。边框对象 {width,color} 或 null；可用 get_layer_detail 读取现值后改。`
                }
            }
            const extra = Object.keys(sides).find((side) => !BORDER_SIDES.includes(side as (typeof BORDER_SIDES)[number]))
            if (extra !== undefined) {
                return `字段 ${key}（${label}）只接受四边键 top/bottom/left/right，收到多余键 "${extra}"。请修正后重试。`
            }
            return null
        }
    }
}

/** 错误文案里的字段中文名（对齐属性面板 label，帮智能体自纠） */
const FIELD_LABELS: Readonly<Record<string, string>> = {
    fontSize: '字号',
    angle: '旋转角',
    'shape.lineHeight': '行高倍数',
    'align.horizontal': '水平对齐',
    'align.vertical': '垂直对齐',
    autowrap: '自动换行',
    font: '字体',
    fontColor: '字色',
    'shape.backgroundColor': '背景色',
    'shape.padding': '内边距',
    'shape.border': '边框',
}

/** 图层类型的合法键面点串清单（错误文案引用，帮智能体自纠） */
function legalStyleKeysOfType(type: LayerType): string[] {
    return STYLE_FIELD_KEYS_BY_TYPE[type].map((segments) => segments.join('.'))
}

function legalStyleKeys(layer: Layer): string[] {
    return legalStyleKeysOfType(layer.type)
}

/**
 * 逐字段修改图层样式属性（写）：key 为图层内字段路径点串，键面 = 内核样式
 * 字段适用面 STYLE_FIELD_KEYS_BY_TYPE（按图层类型查表——内核 updateSpec 对
 * 悬空键照写不误，工具层必须先行拦下非法键）；值域按属性面板策略表校验。
 * 校验全过才进 session.updateSpec（单事务 = 一步撤销）。须携带 docVersion。
 */
function updateLayerSpecDescriptor(session: EditorSession, getDocVersion: () => number): ToolDescriptor {
    return {
        name: 'update_layer_spec',
        description:
            '逐字段修改图层样式属性（写）：key 为图层内字段路径的点串（如 fontSize、fontColor、align.horizontal、shape.padding），仅接受该图层类型的合法样式键（错误时列出全部可选项；几何键——位置与宽高——不在样式键面，尺寸与位置经 add_layer 或 batch_update_layers 的 layout 承载）；数值键按属性面板值域校验（fontSize 正整数 ≥1、shape.lineHeight ≥0 等）。单事务落库 = 一步撤销；须携带 docVersion，过期将被拒绝。',
        inputSchema: {
            type: 'object',
            properties: {
                docVersion: { type: 'number', description: '新鲜度凭据：最近一次读取概览时的 docVersion' },
                path: { type: 'string', description: '图层机器地址，如 layers/0' },
                key: { type: 'string', description: '字段路径点串，如 fontSize、align.horizontal' },
                value: { description: '字段新值（类型随字段；shape.backgroundColor 允许 null 清除）' },
            },
            required: ['docVersion', 'path', 'key', 'value'],
        },
        execute: async (args) => {
            const target = resolveWriteTarget(args, session, getDocVersion)
            if ('rejection' in target) return textResult(target.rejection)
            const { path, layer } = target
            const key = String(args.key)
            const legalKeys = legalStyleKeys(layer)
            if (!legalKeys.includes(key)) {
                const legal = legalKeys.length > 0 ? legalKeys.join('、') : '（该图层类型无样式字段）'
                return textResult(
                    `图层 ${formatLayerAddress(path)}（${layer.type}）不支持字段 "${key}"。合法键面：${legal}。可用 get_layer_detail 读取现值后再改。`,
                )
            }
            const valueRejection = valuePolicyRejection(key, args.value)
            if (valueRejection !== null) return textResult(valueRejection)
            session.updateSpec(path, key.split('.'), args.value)
            return writeResult({ path: formatLayerAddress(path), key, value: args.value, docVersion: getDocVersion() })
        },
    }
}

/** 按路径寻址的写工具共用前置链结果：拒绝文案或解析产物 */
type WriteTargetResolution =
    | { rejection: string }
    | { path: LayerPath; layer: Layer; address: string }

/**
 * 按路径寻址的写工具共用前置链（update_layer_spec / set_layer_expression 同门）：
 * 新鲜度守卫（FR-7 首闸）→ 无文档 → 地址语法 → 图层存在，逐级返回可自纠拒绝
 * 文案；全过返回解析产物。任何拒绝都发生在 session 写调用之前（无部分写入）。
 */
function resolveWriteTarget(
    args: Record<string, unknown>,
    session: EditorSession,
    getDocVersion: () => number,
): WriteTargetResolution {
    const stale = staleGuardRejection(args, getDocVersion)
    if (stale !== null) return { rejection: stale }
    const doc = session.store.doc
    if (doc === null) return { rejection: '当前无打开模板，无法执行写操作。请先打开模板后重试。' }
    const raw = String(args.path)
    const path = parseLayerAddress(raw)
    if (path === null) {
        return {
            rejection: `图层地址语法不符："${raw}"。地址形如 layers/0 或 layers/1/rows/2/…（见 get_template_overview 大纲的 address），请修正后重试。`,
        }
    }
    const layer = resolveLayer(doc, path)
    if (layer === null) {
        return { rejection: `图层地址 "${raw}" 在当前模板无对应图层。可调 find_layers 获取有效 path 清单后再试。` }
    }
    return { path, layer, address: formatLayerAddress(path) }
}

/** 表达式接线面（内核 updateDataExpression 只对三内容层生效，其余静默空转——工具层先行拦下） */
const EXPRESSION_CONTENT_TYPES: ReadonlySet<string> = new Set(['TextLayer', 'ImageLayer', 'QrCodeLayer'])

/**
 * 接线/清除数据字段表达式（写）：expression = '{{字段}}' 原文打标（值字段恒镜像
 * 原文），null 解标（值字段保持现值退字面 = 还原静态文本）——内核
 * updateDataExpression 语义，单事务 = 一步撤销。仅三内容层生效；表格子树返回
 * 可自纠错误（内核对表静默空转，工具层不得让智能体误以为成功）。须携带
 * docVersion。
 */
function setLayerExpressionDescriptor(session: EditorSession, getDocVersion: () => number): ToolDescriptor {
    return {
        name: 'set_layer_expression',
        description:
            "给图层接线/清除 {{字段}} 数据表达式（写）：expression 传 '{{student.name}}' 这类插值原文即接线（值字段镜像原文，批量渲染时求值替换）；传 null 即清除并还原静态文本（值保持现值）。仅文本/图片/二维码内容层支持，表格容器不支持。单事务落库 = 一步撤销；须携带 docVersion，过期将被拒绝。",
        inputSchema: {
            type: 'object',
            properties: {
                docVersion: { type: 'number', description: '新鲜度凭据：最近一次读取概览时的 docVersion' },
                path: { type: 'string', description: '图层机器地址，如 layers/0' },
                expression: {
                    description: "表达式原文（如 '{{student.name}}'）接线；null 清除。字段名见 get_datasource_fields 的 path",
                },
            },
            required: ['docVersion', 'path', 'expression'],
        },
        execute: async (args) => {
            const target = resolveWriteTarget(args, session, getDocVersion)
            if ('rejection' in target) return textResult(target.rejection)
            const { path, layer, address } = target
            if (!EXPRESSION_CONTENT_TYPES.has(layer.type)) {
                return textResult(
                    `图层 ${address}（${layer.type}）不支持表达式接线：仅文本层（TextLayer）、图片层（ImageLayer）、二维码层（QrCodeLayer）可接 {{字段}}。可用 find_layers 找内容层后再试。`,
                )
            }
            if (args.expression !== null && typeof args.expression !== 'string') {
                return textResult(
                    `参数 expression 应为表达式字符串（如 '{{student.name}}'）或 null（清除），收到 ${describeArgValue(args.expression)}。请修正后重试。`,
                )
            }
            const expression = args.expression as string | null
            session.updateDataExpression(path, expression)
            return writeResult({ path: address, expression, docVersion: getDocVersion() })
        },
    }
}

// ---- batch_update_layers：条件选层批量更新（单事务合并步，FR-5）----

/** 批量工具的 undo 合并键：全部写共用，store.transact 同键连续事务合并为一步 */
const BATCH_MERGE_KEY = 'agent:batch'

/** 布局统一面（票 0004）：可选键逐键统一写每个命中层；缺省键不动各层现值 */
interface BatchLayout {
    anchor?: Anchor
    x?: number
    y?: number
    w?: number
    h?: number
}

/** layout 的合法键面（对齐属性面板位置与尺寸组：锚点/X/Y/宽/高） */
const LAYOUT_KEYS = ['anchor', 'x', 'y', 'w', 'h'] as const

/** layout 入参 → (键段, 值) 写序列（经 updateSpec 与样式键同一写入口） */
function layoutWritesOf(layout: BatchLayout): { segments: string[]; value: number | string }[] {
    const writes: { segments: string[]; value: number | string }[] = []
    if (layout.anchor !== undefined) writes.push({ segments: ['position', 'anchor'], value: layout.anchor })
    if (layout.x !== undefined) writes.push({ segments: ['position', 'x'], value: layout.x })
    if (layout.y !== undefined) writes.push({ segments: ['position', 'y'], value: layout.y })
    if (layout.w !== undefined) writes.push({ segments: ['shape', 'width'], value: layout.w })
    if (layout.h !== undefined) writes.push({ segments: ['shape', 'height'], value: layout.h })
    return writes
}

/** layout 键值校验：anchor 九锚点、x/y 整数偏移、w/h 非负整数（面板同值域） */
function layoutRejection(layout: unknown): string | null {
    if (typeof layout !== 'object' || layout === null || Array.isArray(layout)) {
        return `参数 layout 应为对象（可选 anchor/x/y/w/h），收到 ${describeArgValue(layout)}。请修正后重试。`
    }
    const given = layout as Record<string, unknown>
    const extra = Object.keys(given).find((key) => !LAYOUT_KEYS.includes(key as (typeof LAYOUT_KEYS)[number]))
    if (extra !== undefined) {
        return `参数 layout 只接受键 anchor/x/y/w/h，收到多余键 "${extra}"。请修正后重试。`
    }
    if (given.anchor !== undefined && !ANCHORS.includes(given.anchor as Anchor)) {
        return `参数 layout.anchor 应为九锚点之一（${ANCHORS.join(' | ')}），收到 ${describeArgValue(given.anchor)}。请修正后重试。`
    }
    for (const key of ['x', 'y'] as const) {
        const offset = given[key]
        if (offset !== undefined && (typeof offset !== 'number' || !Number.isInteger(offset))) {
            return `参数 layout.${key} 应为整数像素偏移，收到 ${describeArgValue(offset)}。请修正后重试。`
        }
    }
    for (const key of ['w', 'h'] as const) {
        const size = given[key]
        if (size !== undefined && (typeof size !== 'number' || !Number.isInteger(size) || size < 0)) {
            return `参数 layout.${key} 应为非负整数像素，收到 ${describeArgValue(size)}。请修正后重试。`
        }
    }
    return null
}

/**
 * selector 成员类型校验（0005 收口①，写路径严格半边补齐）：桥的宽松校验只查
 * selector 本体是对象，成员类型不符此前被 layerFilterOf 静默丢弃——过滤条件被
 * 架空、批量面意外放大（如 type:42 丢弃后命中全部层）。改为显式拒绝，返回可自纠
 * 错误（读路径 find_layers 的静默收敛维持不变——只读面无放大风险）。
 */
function selectorMemberRejection(selector: Record<string, unknown>): string | null {
    if (selector.type !== undefined && typeof selector.type !== 'string') {
        return `参数 selector.type 应为字符串（图层类型，同 find_layers 的 type 枚举），收到 ${describeArgValue(selector.type)}。请修正后重试。`
    }
    if (selector.nameIncludes !== undefined && typeof selector.nameIncludes !== 'string') {
        return `参数 selector.nameIncludes 应为字符串（按名称含子串过滤），收到 ${describeArgValue(selector.nameIncludes)}。请修正后重试。`
    }
    if (selector.hasExpression !== undefined && typeof selector.hasExpression !== 'boolean') {
        return `参数 selector.hasExpression 应为布尔值，收到 ${describeArgValue(selector.hasExpression)}。请修正后重试。`
    }
    return null
}

/** 批量更新条目：字段路径点串 + 新值（值域校验沿用 update_layer_spec 策略表） */
interface BatchUpdate {
    key: string
    value: unknown
}

/** updates 入参解析：非数组 / 条目缺字符串 key 返回可自纠拒绝，全合法返回清单 */
function parseBatchUpdates(raw: unknown): { rejection: string } | { updates: BatchUpdate[] } {
    if (!Array.isArray(raw)) {
        return { rejection: `参数 updates 应为 {key,value} 条目数组，收到 ${describeArgValue(raw)}。请修正后重试。` }
    }
    const updates: BatchUpdate[] = []
    for (const entry of raw) {
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry) || typeof (entry as Record<string, unknown>).key !== 'string') {
            return { rejection: `参数 updates 条目应为 {key: 字段点串, value: 新值}，收到 ${describeArgValue(entry)}。请修正后重试。` }
        }
        const record = entry as Record<string, unknown>
        updates.push({ key: record.key as string, value: record.value })
    }
    return { updates }
}

/**
 * 按条件批量更新图层（写，FR-5）：selector 复用 find_layers 过滤原语（type /
 * nameIncludes / hasExpression，AND 收敛）；updates 逐条改样式属性（键面白名单
 * 与值域校验沿用 update_layer_spec 口径，逐命中层按其类型校验）；可选 layout
 * 逐键统一布局锚点/偏移/尺寸（对齐语义：提供的键统一写到每个命中层）。
 *
 * 单事务合并：全部写经 updateSpec 共用 mergeKey 'agent:batch'，store.transact
 * 同键连续事务合并为一步——一次调用 = undo 栈恰一步。校验全过才进写（无部分
 * 写入）；selector 空匹配返回 0 层更新且不进任何事务（undo 栈与版本不变）。
 * 须携带 docVersion（写前首闸，FR-7 覆盖批量）。
 */
function batchUpdateLayersDescriptor(session: EditorSession, getDocVersion: () => number): ToolDescriptor {
    return {
        name: 'batch_update_layers',
        description:
            '按条件批量更新图层（写）：selector 为过滤条件对象（type/nameIncludes/hasExpression，同 find_layers 的 AND 收敛）；updates 为 {key,value} 条目数组（字段点串键面与值域同 update_layer_spec，按各命中层类型校验）；可选 layout 逐键统一布局（anchor 九锚点 / x,y 整数偏移 / w,h 非负整数像素，只写提供的键）。全部写合并为单事务 = undo 栈恰一步；空匹配返回 updated:0 且不产生事务。须携带 docVersion，过期将被拒绝。',
        inputSchema: {
            type: 'object',
            properties: {
                docVersion: { type: 'number', description: '新鲜度凭据：最近一次读取概览时的 docVersion' },
                selector: { type: 'object', description: '过滤条件（同 find_layers：type/nameIncludes/hasExpression，可多条件 AND）' },
                updates: { type: 'array', items: { type: 'object' }, description: '{key,value} 条目数组：key 字段点串（如 fontSize），value 新值' },
                layout: { type: 'object', description: '可选布局统一：anchor/x/y/w/h（只写提供的键，逐键统一到每个命中层）' },
            },
            required: ['docVersion', 'selector'],
        },
        execute: async (args) => {
            const stale = staleGuardRejection(args, getDocVersion)
            if (stale !== null) return textResult(stale)
            const doc = session.store.doc
            if (doc === null) {
                return textResult('当前无打开模板，无法批量更新图层。请先打开模板后重试。')
            }
            const selector = args.selector
            if (typeof selector !== 'object' || selector === null || Array.isArray(selector)) {
                return textResult(
                    `参数 selector 应为过滤条件对象（可选 type/nameIncludes/hasExpression，同 find_layers），收到 ${describeArgValue(selector)}。请修正后重试。`,
                )
            }
            const memberRejection = selectorMemberRejection(selector as Record<string, unknown>)
            if (memberRejection !== null) return textResult(memberRejection)
            const parsed = parseBatchUpdates(args.updates)
            if ('rejection' in parsed) return textResult(parsed.rejection)
            const layoutError = args.layout === undefined ? null : layoutRejection(args.layout)
            if (layoutError !== null) return textResult(layoutError)
            const layout = (args.layout ?? {}) as BatchLayout
            const layoutWrites = layoutWritesOf(layout)
            if (parsed.updates.length === 0 && layoutWrites.length === 0) {
                return textResult(
                    '批量更新需要有实际写入：updates 至少一条 {key,value}，或 layout 至少一个键（anchor/x/y/w/h）。请修正后重试。',
                )
            }
            const matched = collectLayerEntries(
                buildLayerOutline(doc, session.store.ui.lockedPaths),
                layerFilterOf(selector as Record<string, unknown>),
            )
            if (matched.length === 0) {
                // 空匹配 = 零写入：不进任何事务（undo 栈与 docVersion 保持不变）；
                // 本调用未开启合并会话，无需 closeMerge
                return writeResult({ updated: 0, paths: [], docVersion: getDocVersion() })
            }
            // 校验全过才进写（无部分写入）：逐命中层 × 逐条目查键面白名单 + 值域
            for (const entry of matched) {
                const legalKeys = legalStyleKeysOfType(entry.node.type)
                for (const update of parsed.updates) {
                    if (!legalKeys.includes(update.key)) {
                        const legal = legalKeys.length > 0 ? legalKeys.join('、') : '（该图层类型无样式字段）'
                        return textResult(
                            `图层 ${formatLayerAddress(entry.path)}（${entry.node.type}）不支持字段 "${update.key}"。合法键面：${legal}。可用 find_layers 按类型缩小选层范围后重试。`,
                        )
                    }
                    const valueRejection = valuePolicyRejection(update.key, update.value)
                    if (valueRejection !== null) return textResult(valueRejection)
                }
            }
            // 单事务合并：全部写共用 mergeKey，同键连续事务在 store 合并为一步
            for (const entry of matched) {
                for (const update of parsed.updates) {
                    session.updateSpec(entry.path, update.key.split('.'), update.value, { mergeKey: BATCH_MERGE_KEY })
                }
                for (const write of layoutWrites) {
                    session.updateSpec(entry.path, write.segments, write.value, { mergeKey: BATCH_MERGE_KEY })
                }
            }
            // 调用末闭合合并会话（0004 评审阻断修复，拖动/缩放 pointerup 同门）：内核
            // 合并判据只看"栈顶步键相等"，不闭合则同键的下一次工具调用并进本步——
            // 一次调用 = undo 栈恰一步的契约即破。键名实参只闭合本键的开放步；
            // 全部写空转（无 patch）时无开放步，此调用为无操作，安全。
            session.store.closeMerge(BATCH_MERGE_KEY)
            return writeResult({
                updated: matched.length,
                paths: matched.map((entry) => formatLayerAddress(entry.path)),
                ...(layoutWrites.length > 0 ? { layout } : {}),
                docVersion: getDocVersion(),
            })
        },
    }
}

// ---- undo / redo：历史导航（executeShortcut 分派，弱副作用）----

/**
 * 历史导航工具（票 0004）：经 executeShortcut 分派（与面板 ⌘Z/⇧⌘Z 同缝），无参
 * 弱副作用。executeShortcut 对 undo/redo 恒返 true（空栈静默空转），"是否生效"
 * 以 store 可撤销性在调用前推导——空栈调用 applied:false、文档零变更。返回
 * applied 与导航后的可撤销性状态（canUndo/canRedo）及 docVersion。
 */
function historyToolDescriptor(
    action: 'undo' | 'redo',
    session: EditorSession,
    getDocVersion: () => number,
): ToolDescriptor {
    const label = action === 'undo' ? '撤销' : '重做'
    return {
        name: action,
        description:
            `${label}最近一步文档变更（弱副作用）：与面板 ⌘Z/⇧⌘Z 同缝（executeShortcut 分派）。无可${label}步时为无操作（applied:false，文档零变更）。` +
            '返回 action、applied 与调用后的可撤销性状态 canUndo/canRedo 及 docVersion（写操作请先重读概览取新版本）。',
        inputSchema: { type: 'object', properties: {} },
        execute: async () => {
            const applicableBefore = action === 'undo' ? session.store.canUndo : session.store.canRedo
            session.executeShortcut(action)
            // ok 随 applied：空栈无操作即失败态（与写工具 ok=变更落库同语义）
            return textResult(
                JSON.stringify({
                    ok: applicableBefore,
                    action,
                    applied: applicableBefore,
                    canUndo: session.store.canUndo,
                    canRedo: session.store.canRedo,
                    docVersion: getDocVersion(),
                }),
            )
        },
    }
}

// ---- save_template：生命周期工具（票 0005，FR-8 强制确认 + 复用宿主保存编排）----

/**
 * 保存当前模板（生命周期，FR-8）：annotations.consequentialHint:true 声明重大动作
 * ——浏览器中介在调用前强制呈现人工确认框（确认才执行、取消不落库），确认语义
 * 属浏览器运行时，工具面只声明注解。execute 复用宿主既有保存编排（全量 PUT：
 * name + 文档各页整存替换，含流链本地校验拦截面），编排经构造时注入
 * （SaveTemplateOrchestration 受控接口）——本工具勿直连网络，测试以受控替身注入。
 *
 * stale 闸不适用（判定留痕）：FR-7 新鲜度闸保护的是「文档写」读-改-写窗口内的
 * 并发交错；保存不触碰会话文档——载荷快照由宿主编排组装、PUT 目标是服务端记录，
 * execute 前后本地 doc 与 docVersion 均不变（无交错窗口可保护，闸为空转）。故
 * 不收取 docVersion 凭据、不跑 staleGuardRejection；IO 失败路径的「文档本地状态
 * 与 docVersion 不变」由测试以文档指纹 + 版本镜像钉住。
 *
 * 返回：成功 = ok + saved + templateId/updatedAt（宿主回读的服务端落库凭据，
 * 保存结果摘要的版本凭据）+ docVersion；失败 = ok:false + reason（宿主编排归因
 * 的权威文案）+ docVersion。工具面不触碰文档，两态的本地冻结均由编排契约保证。
 */
function saveTemplateDescriptor(
    getDocVersion: () => number,
    saveTemplate: SaveTemplateOrchestration,
): ToolDescriptor {
    return {
        name: 'save_template',
        description:
            '保存当前模板到服务端（重大动作，浏览器将先弹确认框；取消则不执行）：走宿主既有保存编排全量 PUT（name + 文档各页整存替换）。返回保存结果摘要（模板 id、服务端记录时间戳 updatedAt、docVersion）；保存失败返回失败原因，本地文档与版本不变。',
        inputSchema: { type: 'object', properties: {} },
        annotations: { consequentialHint: true },
        execute: async () => {
            const outcome = await saveTemplate()
            if (!outcome.ok) {
                return textResult(
                    JSON.stringify({ ok: false, reason: outcome.reason, docVersion: getDocVersion() }),
                )
            }
            return writeResult({
                saved: true,
                templateId: outcome.templateId,
                updatedAt: outcome.updatedAt,
                docVersion: getDocVersion(),
            })
        },
    }
}

/**
 * 本票工具面（只读 4 个 + 写面，写工具在票 0003 起扩表；生命周期 save_template
 * 在票 0005 扩表）。getDocVersion 注入 docVersion 凭据源（宿主桥镜像，见
 * bridge.createDocVersionTracker）——execute 仍只依赖 EditorSession 及其派生状态。
 *
 * 条件化注册（FR-8，票 0005）：save_template 仅当挂载时已有打开文档（session.
 * store.doc 非 null）且宿主已接线保存编排（deps.saveTemplate 存在）才入列——
 * 清单内容随挂载时文档态/接线态裁剪（无模板时不给智能体虚设的保存入口）；注册
 * 动作仍整批（过滤发生在 adapter.start 之前，FR-1「一次性完整注册，失败整批
 * 回滚」语义不变）。宿主侧配套：挂载时点延至首份文档打开（EditorPage
 * openPageDocument 收口），保证生产挂载时文档态已定。
 */
export function buildToolDescriptors(
    session: EditorSession,
    getDocVersion: () => number,
    deps: ToolSurfaceDeps = {},
): readonly ToolDescriptor[] {
    const tools = [
        getTemplateOverviewDescriptor(session, getDocVersion),
        getLayerDetailDescriptor(session, getDocVersion),
        findLayersDescriptor(session, getDocVersion),
        getDatasourceFieldsDescriptor(session, getDocVersion),
        addLayerDescriptor(session, getDocVersion),
        updateLayerSpecDescriptor(session, getDocVersion),
        setLayerExpressionDescriptor(session, getDocVersion),
        batchUpdateLayersDescriptor(session, getDocVersion),
        historyToolDescriptor('undo', session, getDocVersion),
        historyToolDescriptor('redo', session, getDocVersion),
    ]
    const { saveTemplate } = deps
    const conditional = session.store.doc !== null && saveTemplate !== undefined
    return conditional ? [...tools, saveTemplateDescriptor(getDocVersion, saveTemplate)] : tools
}
