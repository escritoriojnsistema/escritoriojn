import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowDown, ArrowLeft, ArrowUp, Plus, Trash2 } from 'lucide-react';
import {
  carResponseModel,
  identifiesCredential,
  validCategoryFormCommand,
  type CategoryDocumentSlot,
  type CategoryField,
  type CategoryForm,
  type CategoryFormCommand,
  type CategoryResponseOptionCommand,
} from '../../../shared/categoryIntake';
import { CommercialError } from '../documentCommercial/api';
import { usePendingNavigation33 } from '../portalIntake/usePendingNavigation33';
import { categoryIntakeApi } from './api';
import { ResponseSettings, responseTypeLabels } from './ResponseSettings';
import './categoryIntake.css';

type Draft = Pick<CategoryFormCommand, 'instructions' | 'fields' | 'documents' | 'reason'>;
type SaveAttempt =
  | { kind: 'form'; command: CategoryFormCommand; key: string }
  | { kind: 'option'; command: CategoryResponseOptionCommand; field: CategoryField; key: string };
type Props = {
  office: string;
  categoryId: string;
  categoryName: string;
  hideBackButton?: boolean;
  onBack: () => void;
  onDenied?: () => void;
  onPendingChange?: (pending: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
};

const draftOf = (form: CategoryForm): Draft => ({
  instructions: form.instructions,
  fields: structuredClone(form.fields),
  documents: structuredClone(form.documents),
  reason: '',
});
const mimeLabels = { 'application/pdf': 'PDF', 'image/png': 'PNG', 'image/jpeg': 'JPEG' } as const;

export function CategoryIntakeSettings(props: Props) {
  return <CategoryIntakeWorkspace key={`${props.office}:${props.categoryId}`} {...props} />;
}

function CategoryIntakeWorkspace({
  office,
  categoryId,
  categoryName,
  hideBackButton = false,
  onBack,
  onDenied,
  onPendingChange,
  onDirtyChange,
}: Props) {
  const [state, setState] = useState<CategoryForm>();
  const [draft, setDraft] = useState<Draft>();
  const [section, setSection] = useState('fields');
  const [fieldIndex, setFieldIndex] = useState(0);
  const [documentIndex, setDocumentIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [reconcile, setReconcile] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [tick, setTick] = useState(0);

  const attempt = useRef<SaveAttempt | null>(null);
  const controller = useRef<AbortController | null>(null);
  const flight = useRef(false);
  const alive = useRef(true);
  const callback = useRef(onPendingChange);
  const denied = useRef(onDenied);
  const keepDraft = useRef(false);
  callback.current = onPendingChange;
  denied.current = onDenied;

  const locked = busy || uncertain;
  const dirty = !!state && !!draft && JSON.stringify(draft) !== JSON.stringify(draftOf(state));
  usePendingNavigation33(locked);

  const dirtyCallback = useRef(onDirtyChange);
  dirtyCallback.current = onDirtyChange;
  useEffect(() => {
    dirtyCallback.current?.(dirty);
  }, [dirty]);
  useEffect(() => () => dirtyCallback.current?.(false), []);
  useEffect(() => {
    callback.current?.(locked);
  }, [locked]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
      callback.current?.(false);
    };
  }, []);

  function fail(cause: unknown) {
    const status = cause instanceof CommercialError ? cause.status : 503;
    setError(cause instanceof Error ? cause.message : 'Não foi possível confirmar a configuração.');
    if (status !== 503) {
      attempt.current = null;
      setUncertain(false);
    }
    if (status === 409) {
      setConflict(true);
      setReconcile(false);
    }
    if ([401, 403, 404].includes(status)) {
      setState(undefined);
      setDraft(undefined);
      setBlocked(true);
      if (status !== 404) denied.current?.();
    }
    return status;
  }

  useEffect(() => {
    if (blocked) return;
    const c = new AbortController();
    void categoryIntakeApi
      .form(office, categoryId, true, c.signal)
      .then(result => {
        if (c.signal.aborted) return;
        if (!result.can_manage) {
          fail(new CommercialError(403));
          return;
        }
        setState(result);
        if (keepDraft.current) {
          setReconcile(true);
          keepDraft.current = false;
        } else {
          setDraft(draftOf(result));
          setConflict(false);
          setReconcile(false);
        }
        setError('');
      })
      .catch(cause => {
        if (!c.signal.aborted) fail(cause);
      });
    return () => c.abort();
  }, [office, categoryId, tick, blocked]);

  function update(next: Partial<Draft>) {
    setDraft(old => (old ? { ...old, ...next } : old));
    setFeedback('');
  }

  function patchField(next: Partial<CategoryField>) {
    if (!draft) return;
    update({ fields: draft.fields.map((item, index) => (index === fieldIndex ? { ...item, ...next } : item)) });
  }

  function patchDocument(next: Partial<CategoryDocumentSlot>) {
    if (!draft) return;
    update({ documents: draft.documents.map((item, index) => (index === documentIndex ? { ...item, ...next } : item)) });
  }

  function move(kind: 'fields' | 'documents', index: number, direction: number) {
    if (!draft) return;
    const items = [...draft[kind]];
    [items[index], items[index + direction]] = [items[index + direction], items[index]];
    update({ [kind]: items });
    if (kind === 'fields') setFieldIndex(index + direction);
    else setDocumentIndex(index + direction);
  }

  function removeFieldAt(index: number) {
    if (!draft) return;
    const remaining = draft.fields.filter((_, i) => i !== index);
    update({ fields: remaining });
    if (index < fieldIndex) setFieldIndex(fieldIndex - 1);
    else if (index === fieldIndex) setFieldIndex(Math.max(0, Math.min(fieldIndex, remaining.length - 1)));
  }

  function removeDocumentAt(index: number) {
    if (!draft) return;
    const remaining = draft.documents.filter((_, i) => i !== index);
    update({ documents: remaining });
    if (index < documentIndex) setDocumentIndex(documentIndex - 1);
    else if (index === documentIndex) setDocumentIndex(Math.max(0, Math.min(documentIndex, remaining.length - 1)));
  }

  async function send(saved: SaveAttempt) {
    if (flight.current || !state?.can_manage || conflict) return;
    attempt.current = saved;
    const c = new AbortController();
    controller.current = c;
    flight.current = true;
    setBusy(true);
    callback.current?.(true);
    setError('');
    setFeedback('');
    try {
      if (saved.kind === 'option') {
        const options = await categoryIntakeApi.saveOption(office, categoryId, saved.command, saved.key, c.signal);
        if (c.signal.aborted || !alive.current) return;
        setState(old => (old ? { ...old, response_options: options } : old));
        setDraft(old =>
          old ? { ...old, fields: old.fields.map(item => (item.key === saved.field.key ? saved.field : item)) } : old,
        );
        setFeedback(saved.command.kind === 'model' ? 'Modelo salvo na categoria.' : 'Tipo de resposta salvo na categoria.');
      } else {
        const result = await categoryIntakeApi.publish(office, categoryId, saved.command, saved.key, c.signal);
        if (c.signal.aborted || !alive.current) return;
        if (!result.can_manage) {
          fail(new CommercialError(403));
          return;
        }
        setState(result);
        setDraft(draftOf(result));
        setFeedback(
          result.enabled
            ? 'Formulário publicado para novas solicitações nesta categoria.'
            : state.enabled
              ? 'Formulário retirado do portal.'
              : 'Rascunho salvo. O cliente verá o formulário quando ele for publicado.',
        );
      }
      attempt.current = null;
      setUncertain(false);
    } catch (cause) {
      if (!c.signal.aborted && alive.current && fail(cause) === 503) setUncertain(true);
    } finally {
      flight.current = false;
      if (alive.current) {
        setBusy(false);
        callback.current?.(!!attempt.current);
      }
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (flight.current || !state?.can_manage || !draft || conflict) return;
    if (attempt.current) {
      void send(attempt.current);
      return;
    }
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const enabled = !(submitter instanceof HTMLButtonElement && submitter.value === 'draft');
    const command: CategoryFormCommand = {
      ...structuredClone(draft),
      enabled,
      expected_revision: state.revision,
      instructions: draft.instructions.trim(),
      reason: draft.reason.trim(),
    };
    if (command.fields.some(item => identifiesCredential(item.label))) {
      setError(
        'Use este formulário para protocolos e outras informações do atendimento. Senhas e códigos de autenticação devem ficar com o cliente.',
      );
      return;
    }
    if (!validCategoryFormCommand(command)) {
      setError(
        'Confira os nomes, as opções (de 2 a 20, sem repetição), os limites dos anexos e o motivo. Para publicar, configure ao menos um campo ou anexo.',
      );
      return;
    }
    void send({ kind: 'form', command, key: crypto.randomUUID() });
  }

  const activeFieldIndex = draft?.fields.length ? Math.min(fieldIndex, draft.fields.length - 1) : 0;
  const activeDocumentIndex = draft?.documents.length ? Math.min(documentIndex, draft.documents.length - 1) : 0;
  const field = draft?.fields[activeFieldIndex];
  const document = draft?.documents[activeDocumentIndex];

  return (
    <section className="category-intake-workspace" aria-label={`Formulário e anexos de ${categoryName}`}>
      <div className="category-intake-top-bar">
        <div className="category-intake-heading">
          {!hideBackButton && (
            <button
              type="button"
              data-operation-local-return
              className="primary-button categories-return-btn"
              disabled={locked}
              onClick={onBack}
            >
              <ArrowLeft size={17} aria-hidden="true" />
              <span>Voltar às categorias</span>
            </button>
          )}
          <div className="category-intake-title-group">
            <h2>Formulário e anexos de {categoryName}</h2>
            {state && (
              <p className="category-intake-status-line">
                <span className={`category-intake-badge ${state.enabled ? 'is-published' : 'is-draft'}`}>
                  {state.enabled ? `Publicado · revisão ${state.revision}` : 'Ainda não publicado para novas solicitações.'}
                </span>
                <span className="category-intake-status-hint">
                  Use Salvar e publicar para disponibilizar esta configuração ao cliente.
                </span>
              </p>
            )}
          </div>
        </div>
        {state && draft && (
          <label className="team-field category-intake-area-field">
            Área da configuração
            <select value={section} disabled={locked} onChange={e => setSection(e.target.value)}>
              <option value="fields">Campos do formulário ({draft.fields.length}/24)</option>
              <option value="documents">Anexos solicitados ({draft.documents.length}/12)</option>
              <option value="publish">Publicação</option>
            </select>
          </label>
        )}
      </div>

      {error && (
        <p role="alert" className="form-feedback error">
          {error}
        </p>
      )}
      {feedback && (
        <p role="status" className="form-feedback">
          {feedback}
        </p>
      )}

      {!blocked && (
        <>
          {!state && (
            <div className="category-intake-settings">
              <button type="button" className="team-text-button" onClick={() => setTick(n => n + 1)}>
                Consultar configuração
              </button>
            </div>
          )}
          {state && draft && (
            <div className="category-intake-settings">
              <form onSubmit={save} noValidate>
                <fieldset disabled={locked || conflict}>
                  {section === 'fields' && (
                    <section className="category-intake-split" aria-label="Campos do formulário">
                      <div className="category-intake-list-pane">
                        <div className="category-intake-pane-header">
                          <h3>
                            Campos do formulário <span className="category-intake-count">({draft.fields.length}/24)</span>
                          </h3>
                          <button
                            type="button"
                            className="category-intake-add-btn"
                            disabled={draft.fields.length >= 24}
                            onClick={() => {
                              update({
                                fields: [
                                  ...draft.fields,
                                  {
                                    key: `campo_${crypto.randomUUID().slice(0, 8)}`,
                                    label: '',
                                    type: 'text',
                                    required: false,
                                    options: [],
                                  },
                                ],
                              });
                              setFieldIndex(draft.fields.length);
                            }}
                          >
                            <Plus size={18} aria-hidden="true" />
                            <span>Adicionar campo</span>
                          </button>
                        </div>

                        <button type="button" className="team-text-button" disabled={draft.fields.length>=24}
                          onClick={()=>{
                            const existing=draft.fields.findIndex(field=>field.model?.mask===carResponseModel.mask);
                            if(existing>=0){setFieldIndex(existing);return;}
                            update({fields:[...draft.fields,{
                              key:`car_${crypto.randomUUID().slice(0,8)}`,
                              label:carResponseModel.name,type:'text',required:false,options:[],model:carResponseModel,
                            }]});
                            setFieldIndex(draft.fields.length);
                          }}>
                          <Plus size={17} aria-hidden="true"/>Adicionar campo Código do CAR
                        </button>

                        {!draft.fields.length ? (
                          <p className="team-empty category-intake-empty-pane">Nenhum campo configurado.</p>
                        ) : (
                          <>
                            <label className="team-field category-intake-picker-field">
                              Campo em edição
                              <select
                                value={activeFieldIndex}
                                onChange={e => setFieldIndex(Number(e.target.value))}
                              >
                                {draft.fields.map((item, index) => (
                                  <option key={item.key} value={index}>
                                    {index + 1}. {item.label || 'Campo sem nome'}
                                  </option>
                                ))}
                              </select>
                            </label>

                            <ul className="category-intake-item-list" aria-label="Lista de campos">
                              {draft.fields.map((item, index) => {
                                const active = index === activeFieldIndex;
                                return (
                                  <li key={item.key} className="category-intake-item" data-active={active || undefined}>
                                    <span className="category-intake-item-name">
                                      {index + 1}. {item.label || 'Campo sem nome'}
                                    </span>
                                    <span className="category-intake-item-actions">
                                      <button
                                        type="button"
                                        className="category-intake-row-btn"
                                        aria-label={`Editar item ${index + 1}`}
                                        onClick={() => setFieldIndex(index)}
                                      >
                                        Editar
                                      </button>
                                      <button
                                        type="button"
                                        className="category-intake-row-btn category-intake-row-btn-danger"
                                        aria-label={`Remover item ${index + 1}`}
                                        onClick={() => removeFieldAt(index)}
                                      >
                                        Remover
                                      </button>
                                    </span>
                                  </li>
                                );
                              })}
                            </ul>
                          </>
                        )}
                      </div>

                      <div className="category-intake-editor-pane">
                        {field ? (
                          <div className="category-intake-editor-card">
                            <div className="category-intake-editor-head">
                              <span className="category-intake-editor-eyebrow">Edição do campo</span>
                              <h4>Configurar tipo de resposta</h4>
                            </div>

                            <label className="team-field">
                              Nome do campo
                              <input
                                maxLength={80}
                                value={field.label}
                                onChange={e => patchField({ label: e.target.value })}
                              />
                            </label>

                            <ResponseSettings
                              key={field.key}
                              field={field}
                              options={state.response_options}
                              onChange={next =>
                                update({ fields: draft.fields.map(item => (item.key === field.key ? next : item)) })
                              }
                              onSave={(command, next) =>
                                void send({ kind: 'option', command, field: next, key: crypto.randomUUID() })
                              }
                            />

                            {field.type === 'select' && (
                              <label className="team-field">
                                Opções, uma por linha (2 a 20)
                                <textarea
                                  rows={4}
                                  value={field.options.join('\n')}
                                  onChange={e => patchField({ options: e.target.value.split('\n') })}
                                />
                              </label>
                            )}

                            <label className="category-intake-check">
                              <input
                                type="checkbox"
                                checked={field.required}
                                onChange={e => patchField({ required: e.target.checked })}
                              />
                              Resposta obrigatória
                            </label>

                            <div className="category-intake-item-controls">
                              <span className="category-intake-controls-label">Ações do Campo</span>
                              <div className="category-intake-action-strip">
                                <button
                                  type="button"
                                  className="category-intake-action-btn"
                                  disabled={activeFieldIndex === 0}
                                  onClick={() => move('fields', activeFieldIndex, -1)}
                                >
                                  <ArrowUp size={16} aria-hidden="true" />
                                  <span>Subir campo</span>
                                </button>
                                <button
                                  type="button"
                                  className="category-intake-action-btn"
                                  disabled={activeFieldIndex === draft.fields.length - 1}
                                  onClick={() => move('fields', activeFieldIndex, 1)}
                                >
                                  <ArrowDown size={16} aria-hidden="true" />
                                  <span>Descer campo</span>
                                </button>
                                <button
                                  type="button"
                                  className="category-intake-action-btn category-intake-action-btn-danger"
                                  onClick={() => removeFieldAt(activeFieldIndex)}
                                >
                                  <Trash2 size={16} aria-hidden="true" />
                                  <span>Remover campo</span>
                                </button>
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div className="category-intake-editor-placeholder">
                            <h4>Configurar tipo de resposta</h4>
                            <p>Adicione um campo ao lado para definir o nome, o tipo de resposta, a máscara e a obrigatoriedade.</p>
                          </div>
                        )}
                      </div>
                    </section>
                  )}

                  {section === 'documents' && (
                    <section className="category-intake-split" aria-label="Anexos solicitados">
                      <div className="category-intake-list-pane">
                        <div className="category-intake-pane-header">
                          <h3>
                            Anexos solicitados <span className="category-intake-count">({draft.documents.length}/12)</span>
                          </h3>
                          <button
                            type="button"
                            className="category-intake-add-btn"
                            disabled={draft.documents.length >= 12}
                            onClick={() => {
                              update({
                                documents: [
                                  ...draft.documents,
                                  {
                                    key: `anexo_${crypto.randomUUID().slice(0, 8)}`,
                                    label: '',
                                    required: false,
                                    max_files: 1,
                                    max_bytes: 10485760,
                                    mime_types: ['application/pdf'],
                                    classification: 'documento',
                                  },
                                ],
                              });
                              setDocumentIndex(draft.documents.length);
                            }}
                          >
                            <Plus size={18} aria-hidden="true" />
                            <span>Adicionar anexo</span>
                          </button>
                        </div>

                        {!draft.documents.length ? (
                          <p className="team-empty category-intake-empty-pane">Nenhum anexo solicitado.</p>
                        ) : (
                          <>
                            <label className="team-field category-intake-picker-field">
                              Anexo em edição
                              <select
                                value={activeDocumentIndex}
                                onChange={e => setDocumentIndex(Number(e.target.value))}
                              >
                                {draft.documents.map((item, index) => (
                                  <option key={item.key} value={index}>
                                    {index + 1}. {item.label || 'Anexo sem nome'}
                                  </option>
                                ))}
                              </select>
                            </label>

                            <ul className="category-intake-item-list" aria-label="Lista de anexos">
                              {draft.documents.map((item, index) => {
                                const active = index === activeDocumentIndex;
                                return (
                                  <li key={item.key} className="category-intake-item" data-active={active || undefined}>
                                    <span className="category-intake-item-name">
                                      {index + 1}. {item.label || 'Anexo sem nome'}
                                    </span>
                                    <span className="category-intake-item-actions">
                                      <button
                                        type="button"
                                        className="category-intake-row-btn"
                                        aria-label={`Editar item ${index + 1}`}
                                        onClick={() => setDocumentIndex(index)}
                                      >
                                        Editar
                                      </button>
                                      <button
                                        type="button"
                                        className="category-intake-row-btn category-intake-row-btn-danger"
                                        aria-label={`Remover item ${index + 1}`}
                                        onClick={() => removeDocumentAt(index)}
                                      >
                                        Remover
                                      </button>
                                    </span>
                                  </li>
                                );
                              })}
                            </ul>
                          </>
                        )}
                      </div>

                      <div className="category-intake-editor-pane">
                        {document ? (
                          <div className="category-intake-editor-card">
                            <div className="category-intake-editor-head">
                              <span className="category-intake-editor-eyebrow">Edição do anexo</span>
                              <h4>Configurar anexo</h4>
                            </div>

                            <div className="category-intake-grid">
                              <label className="team-field">
                                Nome do anexo
                                <input
                                  maxLength={100}
                                  value={document.label}
                                  onChange={e => patchDocument({ label: e.target.value })}
                                />
                              </label>
                              <label className="team-field">
                                Classificação
                                <select
                                  aria-label="Classificação"
                                  value={document.classification}
                                  onChange={e =>
                                    patchDocument({
                                      classification: e.target.value as CategoryDocumentSlot['classification'],
                                    })
                                  }
                                >
                                  <option value="documento">Documento</option>
                                  <option value="identificacao">Identificação</option>
                                  <option value="comprovante">Comprovante</option>
                                </select>
                              </label>
                              <label className="team-field">
                                Quantidade máxima de arquivos
                                <input
                                  type="number"
                                  min={1}
                                  max={10}
                                  step={1}
                                  value={document.max_files}
                                  onChange={e => patchDocument({ max_files: Number(e.target.value) })}
                                />
                              </label>
                              <label className="team-field">
                                Tamanho máximo por arquivo (KiB)
                                <input
                                  type="number"
                                  min={1}
                                  max={10240}
                                  step="any"
                                  value={document.max_bytes / 1024}
                                  onChange={e => patchDocument({ max_bytes: Math.round(Number(e.target.value) * 1024) })}
                                />
                              </label>
                            </div>

                            <p className="customer-note">De 1 KiB a 10 MiB por arquivo. Selecione ao menos um formato.</p>
                            <div className="category-intake-formats" role="group" aria-label="Formatos aceitos">
                              {Object.entries(mimeLabels).map(([mime, label]) => (
                                <label className="category-intake-check" key={mime}>
                                  <input
                                    type="checkbox"
                                    checked={document.mime_types.includes(
                                      mime as CategoryDocumentSlot['mime_types'][number],
                                    )}
                                    onChange={e =>
                                      patchDocument({
                                        mime_types: e.target.checked
                                          ? [...document.mime_types, mime as CategoryDocumentSlot['mime_types'][number]]
                                          : document.mime_types.filter(item => item !== mime),
                                      })
                                    }
                                  />
                                  {label}
                                </label>
                              ))}
                            </div>

                            <label className="category-intake-check">
                              <input
                                type="checkbox"
                                checked={document.required}
                                onChange={e => patchDocument({ required: e.target.checked })}
                              />
                              Anexo obrigatório
                            </label>

                            <div className="category-intake-item-controls">
                              <span className="category-intake-controls-label">Ações do Anexo</span>
                              <div className="category-intake-action-strip">
                                <button
                                  type="button"
                                  className="category-intake-action-btn"
                                  disabled={activeDocumentIndex === 0}
                                  onClick={() => move('documents', activeDocumentIndex, -1)}
                                >
                                  <ArrowUp size={16} aria-hidden="true" />
                                  <span>Subir anexo</span>
                                </button>
                                <button
                                  type="button"
                                  className="category-intake-action-btn"
                                  disabled={activeDocumentIndex === draft.documents.length - 1}
                                  onClick={() => move('documents', activeDocumentIndex, 1)}
                                >
                                  <ArrowDown size={16} aria-hidden="true" />
                                  <span>Descer anexo</span>
                                </button>
                                <button
                                  type="button"
                                  className="category-intake-action-btn category-intake-action-btn-danger"
                                  onClick={() => removeDocumentAt(activeDocumentIndex)}
                                >
                                  <Trash2 size={16} aria-hidden="true" />
                                  <span>Remover anexo</span>
                                </button>
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div className="category-intake-editor-placeholder">
                            <h4>Configurar anexo</h4>
                            <p>Adicione um anexo ao lado para configurar classificação, formatos aceitos e limites de envio.</p>
                          </div>
                        )}
                      </div>
                    </section>
                  )}

                  {section === 'publish' && (
                    <section className="category-intake-publish-pane" aria-label="Publicação da categoria">
                      <h3>Publicação</h3>
                      <div className="category-intake-summary-band">
                        <div>
                          <strong>{draft.fields.length}</strong>
                          <span>campos configurados</span>
                        </div>
                        <div>
                          <strong>{draft.documents.length}</strong>
                          <span>anexos solicitados</span>
                        </div>
                      </div>
                      <label className="team-field">
                        Orientação para o cliente
                        <input
                          maxLength={1000}
                          value={draft.instructions}
                          onChange={e => update({ instructions: e.target.value })}
                        />
                      </label>
                      <p className="customer-note">
                        {draft.fields.length} campos e {draft.documents.length} anexos. A configuração vazia permanece sem
                        publicação. Serviços, preços e modelos documentais conservam suas regras próprias.
                      </p>
                    </section>
                  )}

                  <div className="category-intake-reason-band">
                    <label className="team-field">
                      Motivo da alteração
                      <input
                        maxLength={500}
                        value={draft.reason}
                        onChange={e => update({ reason: e.target.value })}
                      />
                    </label>
                  </div>
                </fieldset>

                {conflict && (
                  <div className="category-intake-conflict">
                    <p role="alert" className="customer-note">
                      A configuração mudou. Seu rascunho foi preservado; consulte a versão atual e confira antes de salvar.
                    </p>
                    {!reconcile ? (
                      <button
                        type="button"
                        className="team-text-button"
                        onClick={() => {
                          keepDraft.current = true;
                          setTick(n => n + 1);
                        }}
                      >
                        Conferir versão atual
                      </button>
                    ) : (
                      <>
                        <p className="customer-note">
                          Versão atual: revisão {state.revision}, {state.enabled ? 'publicada' : 'sem publicação'}.
                          Orientação: {state.instructions || 'Nenhuma'}.
                        </p>
                        <ul>
                          {state.fields.map(item => (
                            <li key={item.key}>
                              {item.label} · {item.response_name ?? responseTypeLabels[item.type]}
                              {item.required ? ' · obrigatório' : ''}
                              {item.options.length ? ` · ${item.options.join(', ')}` : ''}
                            </li>
                          ))}
                          {state.documents.map(item => (
                            <li key={item.key}>
                              {item.label} · {item.max_files} arquivo(s) · {item.max_bytes / 1024} KiB ·{' '}
                              {item.mime_types.map(mime => mimeLabels[mime]).join(', ')}
                              {item.required ? ' · obrigatório' : ''}
                            </li>
                          ))}
                        </ul>
                        <button
                          type="button"
                          className="team-text-button"
                          onClick={() => {
                            setConflict(false);
                            setReconcile(false);
                            setError('');
                          }}
                        >
                          Conferi a versão atual e quero manter meu rascunho
                        </button>
                      </>
                    )}
                  </div>
                )}

                {uncertain && (
                  <p role="alert" className="customer-note category-intake-uncertain">
                    Resultado não confirmado. Repita a operação: os dados e a chave da tentativa foram preservados. A
                    navegação fica bloqueada até a confirmação.
                  </p>
                )}

                <div className="category-intake-footer-actions">
                  <button className="primary-button" type="submit" value="publish" disabled={busy || conflict}>
                    {uncertain ? 'Confirmar mesma tentativa' : 'Salvar e publicar'}
                  </button>
                  {!uncertain && (
                    <>
                      {(!state.enabled || section === 'publish') && (
                        <button
                          type="submit"
                          value="draft"
                          className="secondary-button category-intake-secondary-btn"
                          disabled={busy || conflict}
                        >
                          {state.enabled ? 'Retirar do portal' : 'Salvar rascunho'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="team-text-button category-intake-cancel-btn"
                        disabled={busy || conflict}
                        onClick={() => {
                          if (dirty) {
                            setDraft(draftOf(state));
                            setError('');
                            setFieldIndex(0);
                            setDocumentIndex(0);
                          } else {
                            setTick(n => n + 1);
                          }
                        }}
                      >
                        {dirty ? 'Descartar alterações' : 'Recarregar configuração'}
                      </button>
                    </>
                  )}
                </div>
              </form>
            </div>
          )}
        </>
      )}
    </section>
  );
}
