/**
 * 编辑器挂载点入口（调研 §3.1）：startAgentTools(session) 挂载智能体工具面，
 * 返回句柄供页卸载时 stop。缺省适配器 = WebMCP（document.modelContext）；
 * 不支持环境零注册（返回空句柄），注册失败整批回滚后错误上抛——宿主挂载点
 * 显式记因，编辑器其余功能零影响。
 */
import type { EditorSession } from '@hankchen/canvas-editor'

import { createWebMcpAdapter } from './adapters/webmcp'
import { AgentToolBridge } from './bridge'
import type { AgentBridgeAdapter, AgentToolsHandle, SaveTemplateOrchestration } from './types'

export type { AgentToolsHandle, SaveTemplateOutcome } from './types'

export interface AgentToolsStartOptions {
    /** 适配器清单（缺省 [webmcp]）；测试注入 MockAdapter，未来并存页内适配器 */
    adapters?: readonly AgentBridgeAdapter[]
    /** 宿主保存编排（save_template 注入面，票 0005 FR-8）：缺省 = 宿主未接线，
     *  该工具不注册（条件化注册的依赖半边，文档态半边在 registry） */
    saveTemplate?: SaveTemplateOrchestration
}

/** 挂载智能体工具面（异步：注册失败经 rejects 上抛，已整批回滚） */
export async function startAgentTools(
    session: EditorSession,
    options: AgentToolsStartOptions = {},
): Promise<AgentToolsHandle> {
    const bridge = new AgentToolBridge(options.adapters ?? [createWebMcpAdapter()])
    return await bridge.mount(session, { saveTemplate: options.saveTemplate })
}
