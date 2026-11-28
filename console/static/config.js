/* Configuração opcional do chat embarcado do watsonx Orchestrate (Agente SafeOne).
 *
 * Para conectar ao agente publicado, execute:
 *   orchestrate channels webchat embed --agent-name safeone --env live
 * e preencha os campos abaixo. Enquanto estiverem vazios, a gaveta do Agente SafeOne
 * exibe instruções claras e gera prompts periciais prontos com o contexto da conta atual
 * para você colar diretamente no chat do watsonx Orchestrate.
 */
window.SAFEONE_WXO = {
  orchestrationID: "",
  hostURL: "",
  crn: "",
  deploymentPlatform: "ibmcloud",
  agentId: "",
  agentEnvironmentId: "",
};
