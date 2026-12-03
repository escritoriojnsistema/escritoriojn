import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { CrossLink } from '../operation/CrossLink';
import type {
  ChecklistEntry,
  ChecklistInstance,
  ChecklistScope,
  ChecklistState,
} from '../../../shared/checklists';
import { checklistStateNames } from '../../../shared/checklists';
import type { AttachmentPage } from '../../../shared/attachments';
type AttachmentItem = AttachmentPage['items'][number];
import { paths } from '../../app/routes';
import {
  attachmentsApi,
  attachmentsError,
  type AttachmentsError,
} from '../attachments/api';
import {
  CHECKLIST_ATTACHMENTS_PAGE_SIZE,
  SERVICES_AUTO_LOAD_CAP,
  collectPaginatedItems,
  formatChecklistEntriesTotal,
} from '../services/servicesListModel';

export function ChecklistEntries({
  office,
  request,
  item,
  instance,
  busy,
  canFiles,
  onSave,
  onFailure,
}: {
  office: string;
  request: string;
  item: string;
  instance: ChecklistInstance;
  busy: boolean;
  canFiles: boolean;
  onSave: (
    entry: ChecklistEntry,
    status: ChecklistState,
    file: string | null,
    reason: string,
  ) => void;
  onFailure: (error: AttachmentsError) => void;
}) {
  const [editing, setEditing] = useState<ChecklistEntry>();

  if (editing) {
    return (
      <EntryEditor
        key={`${editing.id}:${editing.version}`}
        office={office}
        request={request}
        item={item}
        entry={editing}
        busy={busy}
        canFiles={canFiles}
        canWaive={instance.can_waive}
        onFailure={onFailure}
        onBack={() => setEditing(undefined)}
        onSave={(status, file, reason) =>
          onSave(editing, status, file, reason)
        }
      />
    );
  }

  const scopeOf = (entry: ChecklistEntry): ChecklistScope =>
    entry.scope ?? 'internal';

  return (
    <div className="checklist-entries-block">
      <div className="checklist-counts">
        <strong>
          {instance.pending}{' '}
          {instance.pending === 1
            ? 'item necessário pendente'
            : 'itens necessários pendentes'}
        </strong>
        {instance.received > 0 && (
          <span>{instance.received} recebidos aguardam validação</span>
        )}
      </div>

      <ul className="checklist-entries" aria-label="Itens do checklist">
        {instance.entries.map(e => (
          <li key={e.id}>
            <details>
              <summary>
                <strong>{e.label}</strong>
                <span>
                  {scopeOf(e) === 'client' ? 'Cliente' : 'Interno'} ·{' '}
                  {!e.applicable
                    ? 'Não aplicável'
                    : checklistStateNames[e.status]}{' '}
                  ·{' '}
                  {e.requirement === 'optional'
                    ? 'Opcional'
                    : e.requirement === 'conditional'
                      ? 'Condicional'
                      : 'Obrigatório'}
                  {e.file_status === 'quarentena' ? ' · Quarentena' : ''}
                </span>
              </summary>
              <p>
                {e.reason} · {e.actor_name ?? 'Autor registrado'} ·{' '}
                {new Date(e.updated_at).toLocaleString('pt-BR')}
              </p>
              {e.condition && (
                <p>
                  Condição:{' '}
                  {e.condition.field === 'origin' ? 'origem' : 'prioridade'} ={' '}
                  {e.condition.equals}
                </p>
              )}
            </details>
            {instance.can_update && e.applicable && (
              <button
                type="button"
                className="services-secondary-btn checklist-entry-edit-btn"
                aria-label={`Editar ${e.label}`}
                disabled={busy}
                onClick={() => setEditing(e)}
              >
                Editar
              </button>
            )}
          </li>
        ))}
      </ul>

      <div className="checklist-list-footer">
        <span>{formatChecklistEntriesTotal(instance.entries.length)}</span>
      </div>
    </div>
  );
}

export function ChecklistHistory({
  instance,
}: {
  instance: ChecklistInstance;
}) {
  return (
    <details className="service-section">
      <summary>Últimos 5 registros do checklist</summary>
      <ul className="checklist-history">
        {instance.history.map(h => (
          <li key={h.id}>
            {instance.entries.find(e => e.id === h.entry_id)?.label} ·{' '}
            {checklistStateNames[h.status]} ·{' '}
            {h.actor_name ?? 'Autor registrado'} ·{' '}
            {new Date(h.created_at).toLocaleString('pt-BR')}
            <p>{h.reason}</p>
          </li>
        ))}
      </ul>
    </details>
  );
}

function EntryEditor({
  office,
  request,
  item,
  entry,
  busy,
  canFiles,
  canWaive,
  onSave,
  onBack,
  onFailure,
}: {
  office: string;
  request: string;
  item: string;
  entry: ChecklistEntry;
  busy: boolean;
  canFiles: boolean;
  canWaive: boolean;
  onSave: (
    status: ChecklistState,
    file: string | null,
    reason: string,
  ) => void;
  onBack: () => void;
  onFailure: (error: AttachmentsError) => void;
}) {
  const [status, setStatus] = useState<ChecklistState>(entry.status);
  const [file, setFile] = useState(entry.file_id ?? '');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [attachments, setAttachments] = useState<AttachmentItem[]>();
  const [revision, setRevision] = useState(0);

  const onFailureRef = useRef(onFailure);
  onFailureRef.current = onFailure;
  const needsFile = status === 'recebido' || status === 'validado';

  useEffect(() => {
    if (!canFiles || !needsFile) return;
    const controller = new AbortController();
    void collectPaginatedItems({
      fetchPage: (page, signal) =>
        attachmentsApi.search(
          office,
          request,
          page,
          CHECKLIST_ATTACHMENTS_PAGE_SIZE,
          signal,
        ),
      getItems: page => page.items,
      getTotal: page => page.total,
      getKey: f => f.id,
      pageSize: CHECKLIST_ATTACHMENTS_PAGE_SIZE,
      maxItems: SERVICES_AUTO_LOAD_CAP,
      signal: controller.signal,
      isFatalError: cause => {
        const failure = attachmentsError(cause);
        return failure.status === 401 || failure.status === 403;
      },
      onBatch: state => {
        if (!controller.signal.aborted) {
          setAttachments(state.items);
        }
      },
    }).catch(cause => {
      if (!controller.signal.aborted) {
        const e = attachmentsError(cause);
        setError(e.message);
        if (e.status === 401 || e.status === 403) onFailureRef.current(e);
      }
    });
    return () => controller.abort();
  }, [office, request, canFiles, needsFile, revision]);

  function save(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (
      reason.trim().length < 5 ||
      reason.length > 500 ||
      /[\u0000-\u001f\u007f]/.test(reason)
    ) {
      setError('Informe um motivo de 5 a 500 caracteres.');
      return;
    }
    if (needsFile && !file) {
      setError('Selecione um arquivo recebido neste item.');
      return;
    }
    setError('');
    onSave(status, needsFile ? file : null, reason.trim());
  }

  const eligibleAttachments =
    attachments?.filter(
      f =>
        f.request_item_id === item &&
        ['quarentena', 'disponivel'].includes(f.status),
    ) ?? [];

  return (
    <section className="checklist-editor" aria-label="Decisão do item">
      <div className="checklist-editor-header">
        <button
          type="button"
          data-operation-local-return
          className="services-subview-back"
          disabled={busy}
          onClick={onBack}
        >
          <ArrowLeft size={16} aria-hidden="true" />
          Voltar aos itens
        </button>
        <h2>{entry.label}</h2>
      </div>

      <form onSubmit={save} noValidate className="checklist-editor-form">
        <fieldset disabled={busy}>
          <div className="service-form-grid">
            <label className="team-field">
              Estado do item
              <select
                value={status}
                onChange={e => setStatus(e.target.value as ChecklistState)}
              >
                <option value="pendente">Pendente</option>
                <option value="recebido" disabled={!canFiles}>
                  Recebido
                </option>
                <option value="validado" disabled={!canFiles}>
                  Validado
                </option>
                {canWaive && <option value="dispensado">Dispensado</option>}
              </select>
            </label>

            {needsFile && (
              <label className="team-field">
                Arquivo do mesmo item
                <select value={file} onChange={e => setFile(e.target.value)}>
                  <option value="">Selecione um anexo</option>
                  {file && !attachments?.some(f => f.id === file) && (
                    <option value={file}>Arquivo já vinculado</option>
                  )}
                  {eligibleAttachments.map(f => (
                    <option
                      key={f.id}
                      value={f.id}
                      disabled={
                        status === 'validado' &&
                        (f.status !== 'disponivel' ||
                          f.scanner_status !== 'clean')
                      }
                    >
                      {f.name} ·{' '}
                      {f.status === 'quarentena' ? 'Quarentena' : 'Disponível'}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <label className="team-field service-name">
              Motivo da decisão
              <input
                maxLength={500}
                value={reason}
                onChange={e => setReason(e.target.value)}
              />
            </label>
          </div>

          {needsFile && (
            <div className="checklist-file-actions">
              <button
                type="button"
                className="services-secondary-btn"
                onClick={() => setRevision(n => n + 1)}
              >
                <RefreshCw size={15} aria-hidden="true" />
                Atualizar arquivos
              </button>
              <p className="customer-note">
                Quarentena permite registrar recebimento; validação exige
                arquivo disponível e antivírus comprovado.{' '}
                <CrossLink
                  to={paths.attachments}
                  origin={{
                    office_id: office,
                    request_id: request,
                    label: 'Voltar ao checklist',
                  }}
                  state={{ office_id: office, request_id: request }}
                >
                  Enviar anexo privado
                </CrossLink>
              </p>
            </div>
          )}

          {error && (
            <p role="alert" className="form-feedback error">
              {error}
            </p>
          )}

          <div className="service-panel-actions">
            <button
              type="submit"
              className="services-primary-btn"
              disabled={busy}
            >
              Registrar decisão
            </button>
          </div>
        </fieldset>
      </form>
    </section>
  );
}
