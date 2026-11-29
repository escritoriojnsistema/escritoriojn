import { useRef, useState, type FormEvent } from 'react';
import { DoorOpen, Plus, Save, X } from 'lucide-react';
import {
  isCashPaymentDestination,
  isCashPaymentType,
  validCashConfigure,
  type CashAccount,
  type CashConfiguration,
  type CashConfigure,
  type CashPaymentMethod,
  type CashSession,
  type CashUnit,
} from '../../../shared/cash';
import {
  evaluateCashSetupReadiness,
  type ManualReceiptMethod,
} from '../../../shared/manualPaymentFlow';

type Kind = CashConfigure['kind'];

type Draft = {
  kind: Kind;
  id: string | null;
  expected_version: number | null;
  name: string;
  active: boolean;
  unit_id: string;
  type: string;
  destination_account_id: string;
};

const accountTypes = {
  cash: 'Espécie (dinheiro físico)',
  bank: 'Bancária (conta interna / manual)',
  digital: 'Digital (carteira ou conta digital)',
};

const methodTypes = {
  cash: 'Dinheiro',
  pix: 'PIX manual',
  card: 'Cartão',
  transfer: 'Transferência',
  boleto: 'Boleto manual',
};

const emptyMessages: Record<Kind, string> = {
  unit: 'Nenhuma unidade cadastrada.',
  account: 'Nenhuma conta cadastrada.',
  payment_method: 'Nenhuma forma de pagamento disponível.',
};

type Preset = {
  kind: 'account' | 'payment_method';
  paymentMethod?: ManualReceiptMethod;
};

function draftFromPreset(
  preset: Preset,
  references: CashConfiguration,
  unitId: string | null,
): Draft {
  const method = preset.paymentMethod;
  const eligibleAccounts = method
    ? references.accounts.filter(
        account =>
          account.active && isCashPaymentDestination(method, account.type),
      )
    : [];
  const unit =
    references.units.find(u => u.active && u.id === unitId) ??
    references.units.find(
      u => u.active && eligibleAccounts.some(a => a.unit_id === u.id),
    ) ??
    references.units.find(u => u.active);
  const accounts = eligibleAccounts.filter(
    account => account.unit_id === unit?.id,
  );
  return {
    kind: preset.kind,
    id: null,
    expected_version: null,
    active: true,
    unit_id: unit?.id ?? '',
    name:
      preset.kind === 'payment_method' && preset.paymentMethod
        ? methodTypes[preset.paymentMethod]
        : '',
    type:
      preset.kind === 'account' ? 'bank' : (preset.paymentMethod ?? 'pix'),
    destination_account_id:
      preset.kind === 'payment_method' && accounts.length === 1
        ? accounts[0].id
        : '',
  };
}

const addLabels: Record<Kind, string> = {
  unit: 'Adicionar unidade',
  account: 'Adicionar conta',
  payment_method: 'Adicionar forma',
};

function List({
  kind,
  title,
  hint,
  items,
  total,
  disabled,
  onEdit,
}: {
  kind: Kind;
  title: string;
  hint: string;
  items: (CashUnit | CashAccount | CashPaymentMethod)[];
  total: number;
  disabled: boolean;
  onEdit: (kind: Kind, value?: CashUnit) => void;
}) {
  const inactiveCount = items.filter(item => !item.active).length;

  return (
    <div className="jn-config-section cash-panel-card">
      <details open={items.length > 0}>
        <summary className="jn-config-summary">
          <h3>
            {title} · {total}
          </h3>
          {inactiveCount > 0 && (
            <span className="jn-config-inactive-note">
              ({inactiveCount} inativa{inactiveCount > 1 ? 's' : ''})
            </span>
          )}
        </summary>
        <div className="jn-config-header-row">
          <p className="customer-note">{hint}</p>
          <button
            type="button"
            className="cash-btn-outline is-compact"
            disabled={disabled}
            onClick={() => onEdit(kind)}
          >
            <Plus size={16} aria-hidden="true" />
            <span>{addLabels[kind]}</span>
          </button>
        </div>
        {!items.length ? (
          <p className="customer-note">{emptyMessages[kind]}</p>
        ) : (
          <ul className="team-list cash-config-list">
            {items.map(item => (
              <li key={item.id} className="cash-config-row">
                <div>
                  <strong>{item.name}</strong>
                  <small>
                    {'destination_account_id' in item
                      ? methodTypes[item.type]
                      : 'type' in item
                        ? accountTypes[item.type]
                        : item.active
                          ? 'Unidade ativa'
                          : 'Unidade inativa'}
                    {'type' in item && ` · ${item.active ? 'Ativa' : 'Inativa'}`}
                  </small>
                </div>
                <button
                  type="button"
                  className="cash-btn-outline is-compact"
                  disabled={disabled}
                  onClick={() => onEdit(kind, item)}
                >
                  Editar
                </button>
              </li>
            ))}
          </ul>
        )}
      </details>
    </div>
  );
}

export function CashConfigurationPanel({
  data,
  references,
  sessions = [],
  busy,
  onSave,
  onClear,
  onUnit,
  onGoOpenCash,
  preset,
}: {
  preset?: Preset;
  data: CashConfiguration;
  references: CashConfiguration;
  sessions?: CashSession[];
  busy: boolean;
  onSave: (input: CashConfigure, key: string) => Promise<boolean>;
  onClear: () => void;
  onUnit: (id: string | null) => void;
  onGoOpenCash?: () => void;
}) {
  const [draft, setDraft] = useState<Draft | undefined>(() =>
    preset ? draftFromPreset(preset, references, data.unit_id) : undefined,
  );
  const [error, setError] = useState('');
  const attempt = useRef<{ payload: string; key: string } | undefined>(
    undefined,
  );
  const readiness = evaluateCashSetupReadiness(references, sessions);

  function edit(kind: Kind, value?: CashUnit) {
    const resource = value as CashAccount | CashPaymentMethod | undefined;
    setError('');
    onClear();
    attempt.current = undefined;
    const defaultUnitId =
      data.unit_id ?? references.units.find(u => u.active)?.id ?? '';
    setDraft({
      kind,
      id: value?.id ?? null,
      expected_version: value?.version ?? null,
      name: value?.name ?? '',
      active: value?.active ?? true,
      unit_id: resource?.unit_id ?? defaultUnitId,
      type:
        resource?.type ??
        (kind === 'account'
          ? references.accounts.some(
              a =>
                a.active && a.type === 'cash' && a.unit_id === defaultUnitId,
            )
            ? 'bank'
            : 'cash'
          : 'pix'),
      destination_account_id:
        resource && 'destination_account_id' in resource
          ? resource.destination_account_id
          : '',
    });
  }

  function set<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft(previous =>
      previous ? { ...previous, [key]: value } : previous,
    );
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!draft || busy) return;
    const base = {
      id: draft.id,
      expected_version: draft.expected_version,
      name: draft.name.trim(),
      active: draft.active,
    };
    const input: unknown =
      draft.kind === 'unit'
        ? { kind: 'unit', ...base }
        : draft.kind === 'account'
          ? {
              kind: 'account',
              ...base,
              unit_id: draft.unit_id,
              type: draft.type,
            }
          : {
              kind: 'payment_method',
              ...base,
              unit_id: draft.unit_id,
              type: draft.type,
              destination_account_id: draft.destination_account_id,
            };
    if (!validCashConfigure(input)) {
      setError('Confira nome, unidade, tipo e conta de destino compatível.');
      return;
    }
    const payload = JSON.stringify(input);
    if (attempt.current?.payload !== payload) {
      attempt.current = { payload, key: crypto.randomUUID() };
    }
    setError('');
    if (await onSave(input, attempt.current.key)) {
      setDraft(undefined);
      attempt.current = undefined;
    }
  }

  const destinations = draft
    ? references.accounts.filter(
        a =>
          a.active &&
          a.unit_id === draft.unit_id &&
          isCashPaymentType(draft.type) &&
          isCashPaymentDestination(draft.type, a.type),
      )
    : [];

  return (
    <section className="cash-configuration" aria-label="Configuração financeira">
      <div className="jn-config-status-bar cash-panel-card">
        <div className="team-section-heading">
          <h2>Configuração inicial de contas e caixa</h2>
          <span
            className={`jn-status-badge ${
              readiness.ready_to_record
                ? 'is-ready'
                : readiness.setup_complete
                  ? 'is-waiting'
                  : 'is-incomplete'
            }`}
          >
            {readiness.status_label}
          </span>
        </div>
        <ol className="cash-setup-steps" aria-label="Preparação do caixa">
          <li>
            Unidade financeira:{' '}
            {readiness.has_active_unit ? 'cadastrada' : 'cadastre sua unidade'}
          </li>
          <li>
            Contas de destino:{' '}
            {readiness.has_active_cash_account
              ? readiness.has_active_non_cash_account
                ? 'espécie e bancária/digital cadastradas'
                : 'espécie cadastrada (adicione uma conta bancária ou digital para receber outros meios)'
              : readiness.has_active_non_cash_account
                ? 'conta bancária ou digital cadastrada'
                : 'cadastre a conta em que você recebe'}
          </li>
          <li>
            Formas de pagamento:{' '}
            {readiness.has_active_payment_method
              ? 'cadastradas'
              : 'vincule às contas para receber'}
          </li>
          <li>
            Abertura do caixa:{' '}
            {readiness.has_open_own_session
              ? 'caixa individual aberto'
              : 'abra seu Caixa para informar pagamentos'}
          </li>
        </ol>
        <p className="customer-note">
          Contas bancárias ou digitais cadastradas aqui são contas internas do
          escritório usadas para receber pagamentos manuais (Pix, boleto,
          transferência ou maquininha avulsa) e como destino em{' '}
          <strong>Configurações → Bancos e Pagamentos</strong>. Elas não exigem
          integração bancária automatizada para funcionar.
        </p>
        {(preset ||
          (readiness.setup_complete && !readiness.has_open_own_session)) &&
          onGoOpenCash && (
            <div className="account-actions">
              <button
                type="button"
                className="cash-btn-primary"
                disabled={busy || !!draft}
                onClick={onGoOpenCash}
              >
                <DoorOpen size={17} aria-hidden="true" />
                <span>Ir para abertura do caixa</span>
              </button>
            </div>
          )}
      </div>

      <div className="cash-config-filter-bar cash-panel-card">
        <label className="team-field">
          Filtrar cadastros por unidade
          <select
            disabled={busy || !!draft}
            value={data.unit_id ?? ''}
            onChange={e => onUnit(e.target.value || null)}
          >
            <option value="">Todas as unidades</option>
            {references.units.map(u => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      {draft && (
        <form
          className="cash-config-editor cash-panel-card"
          onSubmit={save}
          noValidate
        >
          <h2>
            {draft.id ? 'Editar' : 'Adicionar'}{' '}
            {draft.kind === 'unit'
              ? 'unidade'
              : draft.kind === 'account'
                ? 'conta'
                : 'forma de pagamento'}
          </h2>
          <fieldset disabled={busy}>
            <div className="cash-config-grid">
              <label className="team-field cash-wide">
                Nome
                <input
                  autoComplete="off"
                  maxLength={120}
                  placeholder={
                    draft.kind === 'unit'
                      ? 'Ex.: Unidade Matriz'
                      : draft.kind === 'account'
                        ? 'Ex.: Caixa Balcão ou Banco Sicoob JN'
                        : 'Ex.: Dinheiro, Pix Manual ou Cartão Maquininha'
                  }
                  value={draft.name}
                  onChange={e => set('name', e.target.value)}
                />
              </label>
              {draft.kind !== 'unit' && (
                <label className="team-field">
                  Unidade do cadastro
                  <select
                    disabled={busy || !!draft.id}
                    value={draft.unit_id}
                    onChange={e => {
                      set('unit_id', e.target.value);
                      set('destination_account_id', '');
                    }}
                  >
                    <option value="">Selecione</option>
                    {draft.unit_id &&
                      !references.units.some(u => u.id === draft.unit_id) && (
                        <option value={draft.unit_id}>
                          Unidade deste cadastro
                        </option>
                      )}
                    {references.units.map(u => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                        {u.active ? '' : ' (inativa)'}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {draft.kind !== 'unit' && (
                <label className="team-field">
                  Tipo
                  <select
                    disabled={busy || (draft.kind === 'account' && !!draft.id)}
                    value={draft.type}
                    onChange={e => {
                      set('type', e.target.value);
                      set('destination_account_id', '');
                    }}
                  >
                    {Object.entries(
                      draft.kind === 'account' ? accountTypes : methodTypes,
                    ).map(([value, label]) => (
                      <option value={value} key={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {draft.kind === 'payment_method' && (
                <label className="team-field cash-wide">
                  Conta de destino
                  <select
                    value={draft.destination_account_id}
                    onChange={e =>
                      set('destination_account_id', e.target.value)
                    }
                  >
                    <option value="">Selecione a conta compatível</option>
                    {draft.destination_account_id &&
                      !destinations.some(
                        a => a.id === draft.destination_account_id,
                      ) && (
                        <option value={draft.destination_account_id}>
                          Destino atual
                        </option>
                      )}
                    {destinations.map(a => (
                      <option value={a.id} key={a.id}>
                        {a.name} · {accountTypes[a.type]}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {draft.kind === 'payment_method' && draft.type === 'boleto' && (
                <p className="customer-note cash-wide">
                  Use esta forma para registrar boletos já pagos e conferidos na
                  conta bancária selecionada.
                </p>
              )}
              <label className="team-check">
                <input
                  type="checkbox"
                  checked={draft.active}
                  onChange={e => set('active', e.target.checked)}
                />
                Ativo
              </label>
            </div>
          </fieldset>
          {draft.kind === 'payment_method' &&
            draft.unit_id &&
            !destinations.length && (
              <p className="customer-note">
                Nenhuma conta ativa compatível cadastrada para esta unidade e
                tipo. Cadastre uma conta em espécie para dinheiro, uma bancária
                para boleto ou uma bancária/digital para Pix, cartão e
                transferência.
              </p>
            )}
          {error && (
            <p role="alert" className="form-feedback error">
              {error}
            </p>
          )}
          <div className="account-actions">
            <button className="cash-btn-primary" disabled={busy}>
              <Save size={17} aria-hidden="true" />
              <span>Salvar configuração</span>
            </button>
            <button
              data-operation-local-return
              type="button"
              className="cash-btn-outline"
              disabled={busy}
              onClick={() => {
                setDraft(undefined);
                setError('');
                attempt.current = undefined;
                onClear();
              }}
            >
              <X size={17} aria-hidden="true" />
              <span>Cancelar</span>
            </button>
          </div>
        </form>
      )}

      <div className="cash-config-sections">
        <List
          key={`units:${data.unit_id ?? 'all'}`}
          kind="unit"
          title="Unidades"
          hint="Passo 1: cadastre a unidade financeira do escritório (ex.: Unidade Matriz)."
          items={data.units}
          total={data.units_total}
          disabled={busy || !!draft}
          onEdit={edit}
        />
        <List
          key={`accounts:${data.unit_id ?? 'all'}`}
          kind="account"
          title="Contas de destino"
          hint="Passo 2: crie uma conta em espécie para o caixa físico e conta bancária para boleto, ou bancária/digital para Pix, cartão e transferência."
          items={data.accounts}
          total={data.accounts_total}
          disabled={busy || !!draft}
          onEdit={edit}
        />
        <List
          key={`methods:${data.unit_id ?? 'all'}`}
          kind="payment_method"
          title="Formas de pagamento"
          hint="Passo 3: vincule Dinheiro, Pix manual, Cartão, Transferência ou Boleto manual a uma conta ativa compatível."
          items={data.payment_methods}
          total={data.payment_methods_total}
          disabled={busy || !!draft}
          onEdit={edit}
        />
      </div>
    </section>
  );
}
