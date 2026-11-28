import { useState, type FormEvent } from 'react';
import {
  serviceMoney,
  serviceAmountToUnits,
  type ServiceDetail as Detail,
  type ServiceVersion,
  type ServiceQuote,
  type ServiceAdjustment,
} from '../../../shared/services';
import { formatVersionCount } from './servicesListModel';

const formatDate = (value: string) =>
  new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(new Date(value));

function Policy({ version: v }: { version: ServiceVersion }) {
  return (
    <dl className="service-facts">
      <div>
        <dt>Atendimento</dt>
        <dd>
          {v.person_required ? 'Pessoa obrigatória' : 'Pessoa/CPF dispensados'} ·{' '}
          {v.participants_min} participantes mínimos
        </dd>
      </div>
      <div>
        <dt>Entrega</dt>
        <dd>
          {[
            v.approval_required && 'aprovação',
            v.signature_required && 'assinatura',
            v.settlement_required && 'quitação',
          ]
            .filter(Boolean)
            .join(' · ') || 'Sem exigências adicionais'}
        </dd>
      </div>
      <div>
        <dt>Quantidade e ajustes</dt>
        <dd>
          {v.quantity_min}–{v.quantity_max} {v.unit} · desconto até{' '}
          {v.max_discount_bps / 100}% · acréscimo até{' '}
          {v.max_surcharge_bps / 100}%{v.allow_courtesy ? ' · cortesia' : ''}
          {v.allow_price_override ? ' · preço manual' : ''}
        </dd>
      </div>
      <div>
        <dt>Capacidades para executar</dt>
        <dd>
          {v.required_capabilities
            .map(x =>
              x === 'services.perform'
                ? 'Executar serviços'
                : 'Aprovar serviços',
            )
            .join(', ') || 'Capacidade básica de executar serviços'}
        </dd>
      </div>
      {v.fields.length > 0 && (
        <div>
          <dt>Campos</dt>
          <dd>
            {v.fields
              .map(
                f =>
                  `${f.label} (${
                    f.type === 'number'
                      ? 'número'
                      : f.type === 'date'
                        ? 'data'
                        : 'texto'
                  }${f.required ? ', obrigatório' : ''})`,
              )
              .join(' · ')}
          </dd>
        </div>
      )}
      {v.checklist.length > 0 && (
        <div>
          <dt>Checklist do cliente</dt>
          <dd>{v.checklist.join(' · ')}</dd>
        </div>
      )}
    </dl>
  );
}

export function ServiceDetail({
  data,
  busy,
  permissions,
  quote,
  onClearQuote,
  onQuote,
}: {
  data: Detail;
  busy: boolean;
  permissions: string[];
  quote?: ServiceQuote;
  onClearQuote: () => void;
  onQuote: (quantity: number, adjustment: ServiceAdjustment) => void;
}) {
  const [quantity, setQuantity] = useState(
    String(data.current?.quantity_min ?? 1),
  );
  const [kind, setKind] = useState<ServiceAdjustment['kind']>('none');
  const [value, setValue] = useState('0');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const v = data.current;

  function simulate(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const n = Number(quantity);
    const amount =
      kind === 'none' || kind === 'courtesy'
        ? 0
        : serviceAmountToUnits(value);
    if (amount === null) {
      setError('Informe um valor não negativo, com até duas casas decimais.');
      return;
    }
    if (
      !Number.isSafeInteger(n) ||
      n < 1 ||
      (kind !== 'none' && !reason.trim())
    ) {
      setError('Confira a quantidade e o motivo do ajuste.');
      return;
    }
    setError('');
    onClearQuote();
    onQuote(n, {
      kind,
      value: amount,
      reason: kind === 'none' ? '' : reason.trim(),
    });
  }

  return (
    <section className="service-detail" aria-label="Definição do serviço">
      {v ? (
        <>
          <div className="service-detail-header">
            <p className="service-price">
              {serviceMoney(v.price_cents)}{' '}
              <span>
                / {v.unit} · versão {v.number}
              </span>
            </p>
            <p className="customer-note service-detail-meta">
              {v.code} ·{' '}
              {[v.category_parent_name, v.category_name ?? v.category]
                .filter(Boolean)
                .join(' › ')}{' '}
              · vigente desde {formatDate(v.effective_from!)}
            </p>
          </div>
          <details className="service-section">
            <summary>Regras, campos e checklist</summary>
            <Policy version={v} />
          </details>
        </>
      ) : (
        <p className="customer-note service-detail-meta">
          Serviço agendado. Ainda não há versão vigente.
        </p>
      )}

      <details className="service-section">
        <summary>Histórico de versões</summary>
        <ul className="service-history" aria-label="Versões do serviço">
          {data.versions.map(version => (
            <li key={`${version.id}:${version.number}`}>
              <details>
                <summary>
                  Versão {version.number} · {serviceMoney(version.price_cents)} ·{' '}
                  {formatDate(version.effective_from!)}
                </summary>
                <p className="customer-note">
                  {version.name} · {version.reason} · registrada em{' '}
                  {formatDate(version.created_at)}
                </p>
                <Policy version={version} />
              </details>
            </li>
          ))}
        </ul>
        <div className="service-version-summary">
          <span>{formatVersionCount(data.history_total)}</span>
        </div>
      </details>

      {v && permissions.includes('services.perform') && (
        <details className="service-section">
          <summary>Simular valor</summary>
          <p className="customer-note">
            Simulação com a versão vigente. Não cria pedido ou cobrança.
          </p>
          <form onSubmit={simulate} className="service-quote-form">
            <fieldset disabled={busy}>
              <div className="service-form-grid">
                <label className="team-field">
                  Quantidade
                  <input
                    type="number"
                    min={v.quantity_min}
                    max={v.quantity_max}
                    step="1"
                    value={quantity}
                    onChange={e => {
                      onClearQuote();
                      setQuantity(e.target.value);
                    }}
                  />
                </label>
                <label className="team-field">
                  Ajuste
                  <select
                    value={kind}
                    onChange={e => {
                      onClearQuote();
                      setKind(e.target.value as ServiceAdjustment['kind']);
                      setValue('0');
                    }}
                  >
                    <option value="none">Sem ajuste</option>
                    {v.max_discount_bps > 0 &&
                      permissions.includes('services.discount') && (
                        <option value="discount">Desconto (%)</option>
                      )}
                    {v.max_surcharge_bps > 0 &&
                      permissions.includes('services.surcharge') && (
                        <option value="surcharge">Acréscimo (%)</option>
                      )}
                    {v.allow_courtesy &&
                      permissions.includes('services.courtesy') && (
                        <option value="courtesy">Cortesia</option>
                      )}
                    {v.allow_price_override &&
                      permissions.includes('services.price_override') && (
                        <option value="override">Preço unitário (R$)</option>
                      )}
                  </select>
                </label>
                {kind !== 'none' && kind !== 'courtesy' && (
                  <label className="team-field">
                    {kind === 'override'
                      ? 'Preço unitário (R$)'
                      : 'Percentual (%)'}
                    <input
                      inputMode="decimal"
                      value={value}
                      onChange={e => {
                        onClearQuote();
                        setValue(e.target.value);
                      }}
                    />
                  </label>
                )}
                {kind !== 'none' && (
                  <label className="team-field service-name">
                    Motivo do ajuste
                    <input
                      maxLength={500}
                      value={reason}
                      onChange={e => {
                        onClearQuote();
                        setReason(e.target.value);
                      }}
                    />
                  </label>
                )}
              </div>
              {error && (
                <p role="alert" className="form-feedback error">
                  {error}
                </p>
              )}
              <div className="service-quote-actions">
                <button className="services-primary-btn" type="submit">
                  Calcular valor
                </button>
              </div>
            </fieldset>
          </form>
          {quote && (
            <p role="status" className="service-quote">
              Total: {serviceMoney(quote.total_cents)} · versão {quote.version} ·{' '}
              {quote.quantity} {quote.definition.unit}
            </p>
          )}
        </details>
      )}
    </section>
  );
}
