import { useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import type {
  ChecklistDefinition,
  ChecklistModel as Model,
  ChecklistRule,
  ChecklistScope,
} from '../../../shared/checklists';
import {
  checklistScopeDescriptions,
  checklistScopeNames,
  checklistScopes,
  validChecklistDefinition,
} from '../../../shared/checklists';
import type { RequestOption } from '../../../shared/requests';
import { RequestPicker } from '../requests/RequestPicker';
import type { RequestsError } from '../requests/api';
import { checklistsApi, checklistsError, type ChecklistsError } from './api';

const initialFor = (scope: ChecklistScope): ChecklistDefinition =>
  scope === 'client'
    ? {
        name: 'Documentos do cliente',
        items: [
          {
            key: 'documento_1',
            label: 'Documento de identificação',
            requirement: 'required',
            condition: null,
          },
        ],
      }
    : {
        name: 'Conferência interna',
        items: [
          {
            key: 'conferencia_1',
            label: 'Conferir dados do atendimento',
            requirement: 'required',
            condition: null,
          },
        ],
      };

export function ChecklistModel({
  office,
  busy,
  canServices,
  run,
  onFailure,
  initialScope = 'client',
  open = false,
}: {
  office: string;
  busy: boolean;
  canServices: boolean;
  run: <T>(
    work: (signal: AbortSignal) => Promise<T>,
    accept: (result: T) => void,
  ) => void;
  onFailure: (error: ChecklistsError | RequestsError) => void;
  initialScope?: ChecklistScope;
  open?: boolean;
}) {
  const [scope, setScope] = useState<ChecklistScope>(initialScope);
  const [service, setService] = useState<RequestOption>();
  const [model, setModel] = useState<Model>();
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [revision, setRevision] = useState(0);
  const selected = useRef('');
  selected.current = service ? `${service.id}:${scope}` : '';

  useEffect(() => {
    if (!service) return;
    const controller = new AbortController();
    setError('');
    setFeedback('');
    void checklistsApi
      .model(office, service.id, scope, controller.signal)
      .then(v => {
        if (!controller.signal.aborted) setModel(v);
      })
      .catch(cause => {
        if (!controller.signal.aborted) {
          const e = checklistsError(cause);
          setError(e.message);
          if (e.status === 401 || e.status === 403) onFailure(e);
        }
      });
    return () => controller.abort();
  }, [office, service, scope, revision, onFailure]);

  function chooseScope(next: ChecklistScope) {
    if (next === scope) return;
    setScope(next);
    setModel(undefined);
    setError('');
    setFeedback('');
  }

  return (
    <details
      className="checklist-models"
      open={open}
      aria-label="Modelos de checklist"
    >
      <summary className="checklist-models-heading">
        <div>
          <h2>Modelos por serviço ou documento</h2>
          <p>
            O cliente vê o que precisa enviar antes de solicitar. A equipe usa o
            interno para conferir a execução.
          </p>
        </div>
        <span className="checklist-version">
          {model ? `Versão ${model.version}` : 'Ainda não publicado'}
        </span>
      </summary>

      <div
        className="checklist-scope-tabs"
        role="tablist"
        aria-label="Escopo do checklist"
      >
        {checklistScopes.map(value => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={scope === value}
            className={scope === value ? 'active' : ''}
            disabled={busy}
            onClick={() => chooseScope(value)}
          >
            {checklistScopeNames[value]}
          </button>
        ))}
      </div>

      <p className="customer-note">
        {checklistScopeDescriptions[scope]} O mesmo modelo serve para qualquer
        categoria do catálogo — Documentos, Certidões, Registros, Consultoria,
        Contabilidade, Fiscal, Trabalhista, Jurídico, Atendimento e Outros.
        Serviços que não exigem envio do cliente podem ter somente o interno.
      </p>

      {feedback && (
        <p role="status" className="form-feedback">
          {feedback}
        </p>
      )}

      {!canServices ? (
        <p className="customer-note">
          A seleção de serviço exige services.read. Solicite a capacidade ao
          proprietário.
        </p>
      ) : (
        <>
          <RequestPicker
            office={office}
            kind="services"
            label={`serviço do checklist ${
              scope === 'client' ? 'do cliente' : 'interno'
            }`}
            value={service}
            busy={busy}
            onSelect={s => {
              setService(s);
              setModel(undefined);
              setError('');
              setFeedback('');
            }}
            onFailure={onFailure}
          />
          {!service && (
            <p className="customer-note">
              Selecione o serviço ou documento. Um documento do catálogo usa o
              serviço vinculado a ele; a checklist publicada aqui passa a valer
              para os próximos atendimentos.
            </p>
          )}
          {error && (
            <div className="services-inline-error">
              <p role="alert" className="form-feedback error">
                {error}
              </p>
              <button
                type="button"
                className="services-secondary-btn"
                onClick={() => setRevision(n => n + 1)}
              >
                Reabrir modelo
              </button>
            </div>
          )}
          {model && service && (
            <ModelEditor
              key={`${office}:${service.id}:${scope}:${model.version}`}
              model={model}
              busy={busy}
              onPublish={(definition, reason) => {
                const id = service.id;
                const key = `${id}:${scope}`;
                run(
                  signal =>
                    checklistsApi.publish(
                      office,
                      id,
                      model.version,
                      definition,
                      reason,
                      scope,
                      signal,
                    ),
                  value => {
                    if (selected.current === key) {
                      setModel(value);
                      setFeedback(
                        `${checklistScopeNames[scope]} publicado na versão ${value.version}.`,
                      );
                    }
                  },
                );
              }}
            />
          )}
        </>
      )}
    </details>
  );
}

function ModelEditor({
  model,
  busy,
  onPublish,
}: {
  model: Model;
  busy: boolean;
  onPublish: (definition: ChecklistDefinition, reason: string) => void;
}) {
  const [definition, setDefinition] = useState<ChecklistDefinition>(
    model.definition ?? initialFor(model.scope),
  );
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');

  function patch(i: number, value: Partial<ChecklistRule>) {
    setDefinition(d => ({
      ...d,
      items: d.items.map((item, n) => (n === i ? { ...item, ...value } : item)),
    }));
  }

  return (
    <div className="checklist-model-editor">
      <p className="customer-note">
        {model.definition
          ? `Versão ${model.version} publicada.`
          : `${checklistScopeNames[model.scope]} ainda sem versão publicada.`}{' '}
        Atendimentos com checklist aplicado conservam a versão capturada.
      </p>
      <form
        onSubmit={e => {
          e.preventDefault();
          if (busy) return;
          if (!validChecklistDefinition(definition) || reason.trim().length < 5) {
            setError(
              'Confira os itens e informe um motivo de 5 a 500 caracteres.',
            );
            return;
          }
          setError('');
          onPublish(definition, reason.trim());
        }}
        noValidate
      >
        <fieldset disabled={busy}>
          <label className="team-field">
            Nome do modelo
            <input
              value={definition.name}
              maxLength={80}
              onChange={e =>
                setDefinition(d => ({ ...d, name: e.target.value }))
              }
            />
          </label>

          <div className="checklist-model-items">
            {definition.items.map((rule, i) => (
              <div key={rule.key} className="checklist-model-item-row">
                <label className="team-field">
                  Item {i + 1}
                  <input
                    value={rule.label}
                    maxLength={120}
                    onChange={e => patch(i, { label: e.target.value })}
                  />
                </label>
                <label className="team-field">
                  Obrigatoriedade {i + 1}
                  <select
                    value={rule.requirement}
                    onChange={e => {
                      const requirement = e.target
                        .value as ChecklistRule['requirement'];
                      patch(i, {
                        requirement,
                        condition:
                          requirement === 'conditional'
                            ? { field: 'origin', equals: 'portal' }
                            : null,
                      });
                    }}
                  >
                    <option value="required">Obrigatório</option>
                    <option value="optional">Opcional</option>
                    <option value="conditional">Condicional</option>
                  </select>
                </label>
                {rule.condition && (
                  <label className="team-field">
                    Condição {i + 1}
                    <select
                      value={`${rule.condition.field}:${rule.condition.equals}`}
                      onChange={e => {
                        const [field, equals] = e.target.value.split(':');
                        patch(i, {
                          condition: {
                            field: field as 'origin' | 'priority',
                            equals,
                          },
                        });
                      }}
                    >
                      <option value="origin:portal">Origem: portal</option>
                      <option value="origin:presencial">
                        Origem: presencial
                      </option>
                      <option value="origin:whatsapp">Origem: WhatsApp</option>
                      <option value="priority:urgent">
                        Prioridade: urgente
                      </option>
                      <option value="priority:normal">
                        Prioridade: normal
                      </option>
                    </select>
                  </label>
                )}
                <button
                  type="button"
                  className="services-secondary-btn checklist-remove-item-btn"
                  disabled={definition.items.length <= 1}
                  aria-label={`Remover item ${i + 1}`}
                  onClick={() =>
                    setDefinition(d => ({
                      ...d,
                      items: d.items.filter((_, n) => n !== i),
                    }))
                  }
                >
                  Remover
                </button>
              </div>
            ))}
          </div>

          <div className="service-fields-toolbar">
            <button
              type="button"
              className="services-secondary-btn"
              disabled={definition.items.length >= 12}
              onClick={() => {
                let n = 1;
                while (definition.items.some(x => x.key === `arquivo_${n}`)) n++;
                setDefinition(d => ({
                  ...d,
                  items: [
                    ...d.items,
                    {
                      key: `arquivo_${n}`,
                      label: `Arquivo ${n}`,
                      requirement: 'required',
                      condition: null,
                    },
                  ],
                }));
              }}
            >
              <Plus size={16} aria-hidden="true" />
              Adicionar item
            </button>
          </div>

          <label className="team-field">
            Motivo da publicação
            <input
              maxLength={500}
              value={reason}
              onChange={e => setReason(e.target.value)}
            />
          </label>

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
              Publicar versão
            </button>
          </div>
        </fieldset>
      </form>

      <details className="service-section">
        <summary>Últimas 5 versões do modelo</summary>
        <ul className="checklist-history">
          {model.history.map(h => (
            <li key={h.version}>
              v{h.version} · {h.name} · {h.actor_name ?? 'Autor registrado'} ·{' '}
              {new Date(h.created_at).toLocaleString('pt-BR')}
              <p>{h.reason}</p>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
