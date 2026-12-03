import type { CreateRequestInput, RequestDetail, RequestPage, RequestOptions, RequestOptionKind, RequestMutation, RequestMutationResult, RequestFilterStatus } from '../../../shared/requests';
import type { RequestWorkflowState, RequestWorkflowTransitionInput } from '../../../shared/requestWorkflow';
import type { NavigationReturnEntry, ResolvedNavigationReturn } from '../../../shared/navigationReturn';
import { supabase } from '../auth/browser';
import { authenticatedFetch } from '../auth/authenticatedFetch';
import { sessionScope } from '../auth/sessionScope';

export class RequestsError extends Error {
  constructor(public status: number, public code?: string) {
    super(status === 401 ? 'Sua sessão expirou ou foi encerrada. Entre novamente para continuar.'
      : code === 'WORKFLOW_PREINTAKE_LOCKED' ? 'Este atendimento ainda está em pré-atendimento. Encaminhe para um responsável autorizado antes de iniciar a execução.'
      : code === 'WORKFLOW_FORBIDDEN' || code === 'WORKFLOW_NO_EXECUTION_AUTHORITY' ? 'Seu perfil, nível ou acesso à categoria não permite executar esta etapa do fluxo.'
      : code === 'WORKFLOW_NO_REVIEW_AUTHORITY' ? 'Seu perfil ou permissão não permite revisar este atendimento.'
      : code === 'WORKFLOW_NO_PAYMENT_GATE_AUTHORITY' ? 'Seu perfil não possui permissão de Caixa/Cobranças para confirmar o pagamento.'
      : code === 'WORKFLOW_PAYMENT_PENDING' ? 'Ainda existe saldo em aberto no Caixa/Cobranças. Quite a cobrança antes de avançar para a entrega.'
      : code === 'WORKFLOW_INVALID_TRANSITION' || code === 'WORKFLOW_INVALID_STAGE' ? 'Esta ação não corresponde à etapa atual da sequência. Atualize o atendimento e confira a etapa vigente.'
      : code === 'WORKFLOW_VALIDATION' ? 'Confira os dados informados para esta etapa do atendimento.'
      : code === 'WORKFLOW_DELIVERY_CHANNEL_FORBIDDEN' ? 'O canal de entrega escolhido não é permitido para a origem desta solicitação.'
      : code === 'WORKFLOW_RECIPIENT_CONFIRM_REQUIRED' ? 'Confirme a conferência de entrega/destinatário antes de concluir.'
      : code === 'WORKFLOW_RETURN_REASON_REQUIRED' ? 'Informe um motivo de pelo menos 5 caracteres ao devolver para execução.'
      : code === 'WORKFLOW_IDEMPOTENCY_CONFLICT' ? 'Esta etapa já foi enviada com outros dados. Atualize o atendimento.'
      : code === 'WORKFLOW_VERSION_CONFLICT' ? 'O atendimento mudou enquanto você operava. Os dados foram recarregados.'
      : status === 403 ? 'Seu acesso não permite esta operação. Verifique com o proprietário.'
      : status === 404 ? 'Esta solicitação não está disponível. Volte à lista e confira seu acesso.'
      : code === 'REQUEST_IDEMPOTENCY_CONFLICT' ? 'Esta abertura já foi registrada com outros dados. Confira a lista antes de iniciar outra.'
      : code === 'CHARGE_CONFLICT' ? 'Cancele a cobrança ativa na área Cobranças antes de cancelar o atendimento.'
      : code === 'SERVICE_NOT_EFFECTIVE' ? 'Um serviço não possui versão vigente. Confira o catálogo.'
      : status === 409 ? 'A solicitação mudou. Reabra o atendimento antes de alterar novamente.'
      : status === 429 ? 'Limite de pedidos atingido. Consulte suas solicitações e tente novamente mais tarde.'
      : status === 422 ? 'Confira os dados, participantes e limites de cada serviço.'
      : 'Atendimento indisponível no momento. Confira sua conexão e tente novamente.');
  }
}
async function request<T>(path: string, method: 'POST' | 'PATCH', body: unknown, signal?: AbortSignal,base='/api/requests'): Promise<T> {
  if (!supabase) throw new RequestsError(503);
  const controller = new AbortController();
  let changedSession = false;
  let unsubscribe: (() => void) | undefined;
  try {
    signal?.throwIfAborted();
    const { data, error } = await supabase.auth.getSession();
    if (error || !data.session?.access_token) throw new RequestsError(401);
    const started = sessionScope(data.session);
    const subscription = supabase.auth.onAuthStateChange((_event, next) => {
      if (!next || next.user.id !== data.session!.user.id || sessionScope(next) !== started) {
        changedSession = true;
        controller.abort();
      }
    });
    unsubscribe = () => subscription.data.subscription.unsubscribe();
    const response = await authenticatedFetch(`${base}${path}`, {
      method, body: JSON.stringify(body), cache: 'no-store',
      headers: { Authorization: `Bearer ${data.session.access_token}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25_000), ...(signal ? [signal] : [])]),
    }, data.session);
    const result: unknown = await response.json();
    signal?.throwIfAborted();
    const current = await supabase.auth.getSession();
    signal?.throwIfAborted();
    if (changedSession || current.error || !current.data.session || current.data.session.user.id !== data.session.user.id || sessionScope(current.data.session) !== started) throw new RequestsError(401);
    if (!response.ok) {
      const code = result && typeof result === 'object' && 'error' in result && result.error && typeof result.error === 'object' && 'code' in result.error ? String(result.error.code) : undefined;
      throw new RequestsError(response.status, code);
    }
    if (!result || typeof result !== 'object' || !('data' in result) || !result.data || typeof result.data !== 'object') throw new RequestsError(503);
    return result.data as T;
  } catch (cause) {
    if (signal?.aborted) throw cause;
    if (changedSession) throw new RequestsError(401);
    throw cause instanceof RequestsError ? cause : new RequestsError(503);
  } finally { unsubscribe?.(); }
}
export const requestsApi = {
 search:(office_id:string,query:string,scope:'mine'|'queue',status:RequestFilterStatus,page:number,size:number,signal?:AbortSignal)=>request<RequestPage>('/search','POST',{office_id,query,scope,status,page,size},signal),
 options:(office_id:string,kind:RequestOptionKind,query:string,page:number,size:number,signal?:AbortSignal,category_id?:string)=>request<RequestOptions>('/options','POST',{office_id,kind,query,page,size,...(category_id?{category_id}:{})},signal),
 detail:(office_id:string,id:string,page=1,signal?:AbortSignal)=>request<RequestDetail>(`/${id}/detail`,'POST',{office_id,page},signal),
 create:(office_id:string,input:CreateRequestInput,idempotency_key:string,signal?:AbortSignal)=>'preintake' in input ? request<RequestDetail>('/preintake','POST',{office_id,value:((({preintake,...value})=>value)(input)),idempotency_key},signal,'/api/request-levels') : request<RequestDetail>('','POST',{office_id,request:input,idempotency_key},signal),
 mutate:(office_id:string,id:string,expected_version:number,mutation:RequestMutation,signal?:AbortSignal)=>request<RequestMutationResult>(`/${id}/actions`,'POST',{office_id,expected_version,mutation},signal),
 workflowState:(office_id:string,id:string,signal?:AbortSignal)=>request<RequestWorkflowState>(`/${id}/workflow/state`,'POST',{office_id},signal),
 workflowTransition:(office_id:string,id:string,transition:RequestWorkflowTransitionInput,idempotency_key:string,signal?:AbortSignal)=>request<RequestWorkflowState>(`/${id}/workflow/transition`,'POST',{office_id,idempotency_key,transition},signal),
 validateNavigationReturn:(portal:'team'|'client',return_stack:NavigationReturnEntry[],current_pathname?:string,signal?:AbortSignal)=>request<{resolved:ResolvedNavigationReturn|null;return_stack:NavigationReturnEntry[]}>('/navigation-return','POST',{portal,return_stack,current_pathname},signal),
};
export const requestsError=(cause:unknown)=>cause instanceof RequestsError?cause:new RequestsError(503);

export const requestLevelsApi={
 update:(office_id:string,request_id:string,expected_version:number,value:{title:string;message:string;customer_id:string|null;internal_note:string},signal?:AbortSignal)=>request<RequestDetail>('/update-preintake','POST',{office_id,request_id,expected_version,value},signal,'/api/request-levels'),
 handoff:(office_id:string,request_id:string,expected_version:number,reason:string,signal?:AbortSignal)=>request<RequestMutationResult>('/handoff','POST',{office_id,request_id,expected_version,reason},signal,'/api/request-levels'),
 transfer:(office_id:string,request_id:string,expected_version:number,assignee_id:string,reason:string,signal?:AbortSignal)=>request<RequestMutationResult>('/transfer-exception','POST',{office_id,request_id,expected_version,assignee_id,reason},signal,'/api/request-levels'),
 revoke:(office_id:string,request_id:string,expected_version:number,reason:string,signal?:AbortSignal)=>request<RequestDetail>('/revoke-exception','POST',{office_id,request_id,expected_version,reason},signal,'/api/request-levels')
};
