/**
 * 工具描述符表（spec 0001 实现决策 1，调研 §3.1）：execute 闭包只依赖
 * EditorSession 与寻址层（selectors），与任何适配器无关——适配器只广播描述符、
 * 把调用送回 execute。UI 同源（实现决策 7）：execute 读宿主 EditorSession
 * 现有状态（store.doc / store.ui），画布与面板经既有订阅自动同步。
 *
 * 本票（0001 桥接骨架 tracer）只注册 `get_template_overview`；round 1 全量
 * 工具面（11 个）在票 0002 扩表。
 */
import { buildLayerOutline, type EditorSession, type LayerOutlineNode } from '@hankchen/canvas-editor'

import { formatLayerAddress } from './selectors'
import type { ToolDescriptor } from './types'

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
 * （只读工具恒可枚举，写工具的「无模板不注册」属 round 1 全量面策略）。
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

/** tracer 工具：get_template_overview（只读，返回值携带当前 docVersion 作凭据） */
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
 * 本票工具面（只读 tracer 一个）。getDocVersion 注入 docVersion 凭据源
 * （宿主桥镜像，见 bridge.createDocVersionTracker）——execute 仍只依赖
 * EditorSession 及其派生状态。
 */
export function buildToolDescriptors(
    session: EditorSession,
    getDocVersion: () => number,
): readonly ToolDescriptor[] {
    return [getTemplateOverviewDescriptor(session, getDocVersion)]
}
