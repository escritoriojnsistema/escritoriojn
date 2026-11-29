import { useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import {
  Archive,
  ChevronRight,
  CircleUserRound,
  Clock3,
  History,
  Landmark,
  Layers3,
  Package,
  Shield,
  ShieldCheck,
  Smartphone,
  UsersRound,
} from 'lucide-react';
import { useAuth } from '../auth/AuthProvider';
import { OperationHeading, OperationLayout } from '../operation/OperationLayout';
import { OperationalFeedback } from '../operation/OperationalAccess';
import { paths } from '../../app/routes';
import { CategoriesSettings } from './CategoriesSettings';
import { LegalSettings } from './LegalSettings';
import { InfoTrigger } from '../privacy/InfoTrigger';
import { OperationsSettings } from './OperationsSettings';
import { AccessSettings } from './AccessSettings';
import { ImportSettings } from './ImportSettings';
import { PaymentProvidersSettings } from './PaymentProvidersSettings';
import {
  buildSettingsHubItems,
  isSettingsSectionAllowed,
  resolveEligibleSettingsContexts,
  SETTINGS_SECTION_TITLES,
  settingsSectionDescription,
  type SettingsIconKey,
  type SettingsSection,
} from './settingsHubModel';
import '../team/team.css';
import './settings.css';

const MODULE_ICONS: Record<SettingsIconKey, typeof Package> = {
  imports: Package,
  operations: ShieldCheck,
  privacy: Shield,
  legal: Shield,
  audit: History,
  archives: Archive,
  team: UsersRound,
  categories: Layers3,
  access: Clock3,
  paymentsConfig: Landmark,
  account: CircleUserRound,
};

export default function SettingsPage({
  section = 'home',
  client = false,
}: {
  section?: SettingsSection;
  client?: boolean;
}) {
  const auth = useAuth();
  const location = useLocation();
  const [selected, setSelected] = useState(
    typeof location.state?.office_id === 'string'
      ? location.state.office_id
      : '',
  );
  const [busy, setBusy] = useState(false);
  const [actions, setActions] = useState<ReactNode>();
  const [headerAction, setHeaderAction] = useState<ReactNode>();

  const { scoped, eligible } = resolveEligibleSettingsContexts(
    auth.contexts,
    section,
    client,
  );
  const legal = section === 'privacy' || section === 'legal';
  const context =
    eligible.find(c => c.office_id === selected) ?? eligible[0] ?? scoped[0];

  if (auth.status === 'loading') return <OperationalFeedback status="loading" />;
  if (auth.status === 'signedOut' || auth.status === 'expired') {
    return <Navigate replace to={client ? paths.client : paths.team} />;
  }
  if (auth.status !== 'authorized' || !context) {
    return (
      <OperationalFeedback
        status={auth.status === 'unavailable' ? 'unavailable' : 'denied'}
      />
    );
  }

  const items = buildSettingsHubItems(context, client);
  const allowed = isSettingsSectionAllowed(section, items);
  const isHomeHub = section === 'home';

  return (
    <OperationLayout
      client={client}
      busy={busy}
      viewportLock
      contextActions={actions}
    >
      <div
        className={`settings-main is-viewport-screen${
          isHomeHub ? ' is-hub-screen' : ' is-sub-screen'
        }`}
      >
        <div className="settings-header-row">
          <OperationHeading
            context={context}
            showRole={false}
            action={section === 'categories' ? headerAction : undefined}
            title={SETTINGS_SECTION_TITLES[section]}
            description={settingsSectionDescription(section, client)}
          />
          {eligible.length > 1 && (
            <label className="settings-office-select">
              <span>Escritório</span>
              <select
                disabled={busy}
                value={context.office_id}
                onChange={e => setSelected(e.target.value)}
              >
                {eligible.map(c => (
                  <option key={c.office_id} value={c.office_id}>
                    {c.office_name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {!allowed ? (
          <p role="alert" className="form-feedback error">
            Seu acesso não permite alterar esta configuração.
          </p>
        ) : isHomeHub ? (
          <div className="settings-hub-frame">
            <nav
              aria-label="Opções de configurações"
              className="settings-destinations"
            >
              {items.map(({ label, description, path, iconKey }) => {
                const Icon = MODULE_ICONS[iconKey];
                return (
                  <Link
                    key={path}
                    to={path}
                    state={{ office_id: context.office_id }}
                    className="settings-module-card"
                  >
                    <Icon
                      className="settings-module-icon"
                      size={20}
                      aria-hidden="true"
                    />
                    <span className="settings-module-copy">
                      <strong>{label}</strong>
                      <small>{description}</small>
                    </span>
                    <ChevronRight
                      className="settings-chevron"
                      size={18}
                      aria-hidden="true"
                    />
                  </Link>
                );
              })}
              <InfoTrigger section="app" className="settings-module-card">
                <Smartphone
                  className="settings-module-icon"
                  size={20}
                  aria-hidden="true"
                />
                <span className="settings-module-copy">
                  <strong>App</strong>
                  <small>Instalação e versão neste dispositivo.</small>
                </span>
                <ChevronRight
                  className="settings-chevron"
                  size={18}
                  aria-hidden="true"
                />
              </InfoTrigger>
            </nav>
          </div>
        ) : (
          <div className="settings-section-frame">
            {section === 'payments' ? (
              <PaymentProvidersSettings
                key={context.office_id}
                office={context.office_id}
                onPendingChange={setBusy}
              />
            ) : section === 'imports' ? (
              <ImportSettings
                key={context.office_id}
                office={context.office_id}
                onPendingChange={setBusy}
                onActionsChange={setActions}
              />
            ) : section === 'operations' ? (
              <OperationsSettings
                key={context.office_id}
                office={context.office_id}
                onPendingChange={setBusy}
              />
            ) : section === 'categories' ? (
              <CategoriesSettings
                key={context.office_id}
                office={context.office_id}
                onPendingChange={setBusy}
                onHeaderAction={setHeaderAction}
              />
            ) : legal ? (
              <LegalSettings
                key={context.office_id}
                office={context.office_id}
                busy={busy}
                canEditCopyright={
                  section === 'privacy' && eligible.includes(context)
                }
                canEditController={
                  section === 'privacy' && context.role_code === 'owner'
                }
                onPendingChange={setBusy}
              />
            ) : (
              <AccessSettings
                key={context.office_id}
                office={context.office_id}
                onPendingChange={setBusy}
              />
            )}
          </div>
        )}
      </div>
    </OperationLayout>
  );
}
