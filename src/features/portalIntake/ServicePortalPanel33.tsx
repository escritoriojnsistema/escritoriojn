import { useEffect, useRef, useState } from 'react';
import {
  validServicePublish33,
  type PortalServiceManage33,
  type PortalServicePublish33,
} from '../../../shared/portalIntake';
import type { ServiceVersion } from '../../../shared/services';
import { CommercialError } from '../documentCommercial/api';
import { intakeApi33 } from './api';
import { usePendingNavigation33 } from './usePendingNavigation33';

export function ServicePortalPanel33({
  office,
  serviceId,
  version,
  onReopen,
  onPendingChange,
  onExpandedChange,
  onDenied,
}: {
  office: string;
  serviceId: string;
  version: ServiceVersion | null;
  onReopen: () => void;
  onPendingChange: (v: boolean) => void;
  onExpandedChange: (v: boolean) => void;
  onDenied: (s: number) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [state, setState] = useState<PortalServiceManage33>();
  const [enabled, setEnabled] = useState(false);
  const [instructions, setInstructions] = useState('');
  const [reason, setReason] = useState('');
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [tick, setTick] = useState(0);
  const [conflict, setConflict] = useState(false);

  const alive = useRef(true);
  const flight = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const attempt = useRef<{
    command: PortalServicePublish33;
    key: string;
  } | null>(null);
  const pendingCallback = useRef(onPendingChange);
  pendingCallback.current = onPendingChange;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
      pendingCallback.current(false);
    };
  }, []);

  function fail(e: unknown) {
    const status = e instanceof CommercialError ? e.status : 503;
    setError(e instanceof Error ? e.message : 'Não foi possível consultar.');
    if (status !== 503) attempt.current = null;
    if (status === 409) {
      setConflict(true);
      setChecked(false);
    }
    if ([401, 403, 404].includes(status)) {
      setState(undefined);
      setInstructions('');
      setReason('');
      setChecked(false);
      if (status !== 404) onDenied(status);
    }
  }

  useEffect(() => {
    if (!expanded) return;
    const c = new AbortController();
    void intakeApi33
      .manage(office, serviceId, c.signal)
      .then(v => {
        if (!c.signal.aborted) {
          setState(v);
          setEnabled(v.enabled);
          setInstructions(v.instructions);
          setChecked(false);
          setConflict(false);
          setError('');
        }
      })
      .catch(e => {
        if (!c.signal.aborted) fail(e);
      });
    return () => c.abort();
  }, [office, serviceId, expanded, tick]);

  const locked = busy || !!attempt.current;
  usePendingNavigation33(locked);

  const command: PortalServicePublish33 | undefined =
    state?.current_version_id && state.current_version_id === version?.id
      ? {
          expected_revision: state.revision,
          version_id: state.current_version_id,
          enabled,
          instructions: instructions.trim(),
          reason: reason.trim(),
        }
      : undefined;

  async function save() {
    if (flight.current) return;
    if (
      !attempt.current &&
      (!state?.can_manage ||
        conflict ||
        !command ||
        !validServicePublish33(command) ||
        (enabled && !checked))
    ) {
      return;
    }
    const c = new AbortController();
    controller.current = c;
    flight.current = true;
    setBusy(true);
    pendingCallback.current(true);
    setError('');
    setFeedback('');
    try {
      const a = attempt.current ?? {
        command: command!,
        key: crypto.randomUUID(),
      };
      attempt.current = a;
      const v = await intakeApi33.publish(
        office,
        serviceId,
        a.command,
        a.key,
        c.signal,
      );
      if (alive.current && !c.signal.aborted) {
        attempt.current = null;
        setState(v);
        setEnabled(v.enabled);
        setInstructions(v.instructions);
        setReason('');
        setChecked(false);
        setFeedback(
          v.enabled
            ? 'Formulário desta versão publicado no portal.'
            : 'Novas aberturas deste formulário foram desativadas.',
        );
      }
    } catch (e) {
      if (alive.current && !c.signal.aborted) fail(e);
    } finally {
      flight.current = false;
      if (alive.current) {
        setBusy(false);
        pendingCallback.current(!!attempt.current);
      }
    }
  }

  return (
    <section className="services-panel-card service-portal-card">
      <details
        className="service-section"
        onToggle={e => {
          const next = e.currentTarget.open;
          setExpanded(next);
          onExpandedChange(next);
        }}
      >
        <summary
          onClick={e => {
            if (locked) e.preventDefault();
          }}
        >
          Pedidos digitais
        </summary>
        <section
          className="service-portal-body"
          aria-label="Publicação do formulário do serviço"
        >
          <p className="customer-note">
            A publicação inclui os campos desta versão e o checklist do cliente.
            Confira o conteúdo antes de disponibilizá-lo. Modelos documentais
            usam a publicação de modelos existente.
          </p>
          {error && (
            <p className="form-feedback error" role="alert">
              {error}
            </p>
          )}
          {feedback && (
            <p role="status" className="form-feedback">
              {feedback}
            </p>
          )}
          {state && (
            <>
              <p className="customer-note">
                {state.enabled && state.version_id === state.current_version_id
                  ? 'Versão publicada para pedidos do portal.'
                  : state.enabled
                    ? 'Versão do serviço alterada. Confira e republique o formulário.'
                    : 'Formulário ainda não disponível para novas aberturas.'}
              </p>
              {state.can_manage ? (
                <>
                  {state.current_version_id !== version?.id ? (
                    <p className="customer-note">
                      A versão mudou.{' '}
                      <button
                        type="button"
                        className="services-secondary-btn"
                        disabled={locked}
                        onClick={onReopen}
                      >
                        Reabrir serviço para conferir campos e preço
                      </button>
                    </p>
                  ) : (
                    <details className="service-section">
                      <summary>Conferir conteúdo público desta versão</summary>
                      <p className="customer-note">
                        {version.name} · {version.price_cents / 100} reais /{' '}
                        {version.unit}
                      </p>
                      <ul className="service-portal-preview-list">
                        {version.fields.map(f => (
                          <li key={f.key}>
                            {f.label} · {f.type}
                            {f.required ? ' · obrigatório' : ''}
                          </li>
                        ))}
                        {version.checklist.map(label => (
                          <li key={label}>{label}</li>
                        ))}
                      </ul>
                      <p className="customer-note">
                        Inclui também o modelo publicado de Checklist do
                        cliente, conferível na configuração de checklists do
                        serviço. Checklist interno não será exibido.
                      </p>
                    </details>
                  )}
                  <fieldset
                    className="service-portal-fieldset"
                    disabled={locked || conflict}
                  >
                    <label className="service-check">
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={e => setEnabled(e.target.checked)}
                      />
                      <span>Disponibilizar esta versão no portal</span>
                    </label>
                    <div className="service-form-grid">
                      <label className="team-field service-name">
                        Orientação pública do serviço
                        <input
                          maxLength={1000}
                          value={instructions}
                          onChange={e => setInstructions(e.target.value)}
                        />
                      </label>
                      <label className="team-field service-name">
                        Motivo da publicação
                        <input
                          maxLength={500}
                          value={reason}
                          onChange={e => setReason(e.target.value)}
                        />
                      </label>
                    </div>
                    {enabled && (
                      <label className="service-check">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={e => setChecked(e.target.checked)}
                        />
                        <span>
                          Conferi que os campos e o checklist são próprios para
                          o cliente
                        </span>
                      </label>
                    )}
                  </fieldset>
                  <div className="service-panel-actions">
                    <button
                      type="button"
                      className="services-primary-btn"
                      disabled={
                        busy ||
                        (!attempt.current &&
                          (conflict ||
                            !command ||
                            !validServicePublish33(command) ||
                            (enabled && !checked)))
                      }
                      onClick={() => void save()}
                    >
                      Registrar publicação
                    </button>
                    {!attempt.current && (
                      <button
                        type="button"
                        className="services-secondary-btn"
                        disabled={busy}
                        onClick={() => setTick(n => n + 1)}
                      >
                        Atualizar publicação
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <p className="customer-note">
                    A publicação deste serviço é feita pela área de modelos ou
                    exige gestão autorizada.
                  </p>
                  {!attempt.current && (
                    <div className="service-panel-actions">
                      <button
                        type="button"
                        className="services-secondary-btn"
                        disabled={busy}
                        onClick={() => setTick(n => n + 1)}
                      >
                        Atualizar publicação
                      </button>
                    </div>
                  )}
                </>
              )}
            </>
          )}
          {attempt.current && (
            <p className="customer-note">
              Resultado não confirmado. Registrar publicação repete a mesma
              tentativa com a chave e os dados preservados.
            </p>
          )}
          {!state && !attempt.current && (
            <div className="service-panel-actions">
              <button
                type="button"
                className="services-secondary-btn"
                disabled={busy}
                onClick={() => setTick(n => n + 1)}
              >
                Atualizar publicação
              </button>
            </div>
          )}
        </section>
      </details>
    </section>
  );
}
