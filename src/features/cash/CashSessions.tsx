import type { UIEvent } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { CashDashboard } from '../../../shared/cash';
import { formatCashSessionsTotal } from './cashListModel';

export const cashMoney = (cents: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    cents / 100,
  );

export function CashSessions({
  data,
  onStatement,
  onScroll,
}: {
  data: CashDashboard;
  onStatement?: (id: string) => void;
  onScroll?: (event: UIEvent<HTMLUListElement>) => void;
}) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const heading = data.scope === 'own' ? 'Meus caixas' : 'Caixas do escritório';

  return (
    <section
      className={`cash-sessions${data.sessions.length ? '' : ' is-empty'}`}
      aria-label={data.scope === 'own' ? 'Meus caixas' : 'Caixas consolidados'}
    >
      <div className="cash-sessions-header">
        <h2>{heading}</h2>
        <span className="cash-sessions-count">
          {formatCashSessionsTotal(data.total)}
        </span>
      </div>

      {!data.sessions.length ? (
        <p className="cash-sessions-empty team-empty">
          {data.scope === 'own'
            ? 'Você ainda não tem um caixa aberto.'
            : 'Nenhum caixa neste filtro.'}
        </p>
      ) : (
        <ul className="cash-sessions-list" onScroll={onScroll}>
          {data.sessions.map(s => (
            <li className="cash-session" key={s.id}>
              <div className="cash-session-top">
                <div className="cash-session-info">
                  <div className="cash-session-heading">
                    <strong>{s.unit_name}</strong>
                    <span
                      className={`cash-session-badge${
                        s.status === 'open' ? ' is-open' : ' is-closed'
                      }`}
                    >
                      {s.status === 'open' ? 'Aberto' : 'Fechado'}
                    </span>
                  </div>
                  <p className="customer-note cash-session-meta">
                    {s.is_self ? 'Minha operação' : s.operator_name} ·{' '}
                    {s.account_name} ·{' '}
                    {new Date(s.opened_at).toLocaleString('pt-BR', {
                      timeZone: zone,
                    })}{' '}
                    ({zone})
                  </p>
                </div>
                {onStatement && (
                  <button
                    type="button"
                    className="cash-session-action"
                    onClick={() => onStatement(s.id)}
                  >
                    <span>Extrato e operações</span>
                    <ArrowUpRight size={15} aria-hidden="true" />
                  </button>
                )}
              </div>

              <dl className="cash-totals cash-session-totals">
                <div>
                  <dt>Fundo inicial</dt>
                  <dd>{cashMoney(s.opening_cents)}</dd>
                </div>
                <div>
                  <dt>Dinheiro em espécie</dt>
                  <dd>{cashMoney(s.numerario_cents)}</dd>
                </div>
                <div>
                  <dt>Recebido em serviços</dt>
                  <dd>{cashMoney(s.received_cents)}</dd>
                </div>
              </dl>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
