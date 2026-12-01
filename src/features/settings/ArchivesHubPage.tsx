import { useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { OperationHeading, OperationLayout } from '../operation/OperationLayout';
import { OperationalFeedback } from '../operation/OperationalAccess';
import { RetentionSettingsPanel } from '../operation/RetentionSettingsPanel';
import { DeletedAccountsPanel } from '../operation/DeletedAccountsPanel';
import { TeamLifecycleArchive } from '../team/TeamLifecycleArchive';
import GovernancePage from '../governance/GovernancePage';
import { RequestArchivesPanel } from '../requests/RequestArchivesPanel';
import { SecurityBackupArchivePanel } from './SecurityBackupArchivePanel';
import { paths } from '../../app/routes';
import './settings.css';

export default function ArchivesHubPage() {
  const auth = useAuth();
  const location = useLocation();
  const initialState = (location.state ?? null) as { office_id?: string; tab?: string } | null;
  const [selected, setSelected] = useState(
    typeof initialState?.office_id === 'string' ? initialState.office_id : '',
  );
  const [tab, setTab] = useState(
    typeof initialState?.tab === 'string' ? initialState.tab : '',
  );
  const [busy, setBusy] = useState(false);

  const contexts = auth.contexts.filter(
    c =>
      c.role_code !== 'client' &&
      (c.permissions.includes('archives.manage') ||
        (c.role_code === 'owner' && c.permissions.includes('settings.access')) ||
        (['owner', 'admin'].includes(c.role_code) &&
          (c.permissions.includes('users.manage') ||
            (c.permissions.includes('requests.archives.manage') &&
              c.permissions.includes('requests.read'))))),
  );
  const context = contexts.find(c => c.office_id === selected) ?? contexts[0];

  if (auth.status === 'loading') return <OperationalFeedback status="loading" />;
  if (auth.status === 'signedOut' || auth.status === 'expired') {
    return <Navigate replace to={paths.team} />;
  }
  if (auth.status !== 'authorized' || !context) {
    return (
      <OperationalFeedback
        status={auth.status === 'unavailable' ? 'unavailable' : 'denied'}
      />
    );
  }

  const canTeam =
    ['owner', 'admin'].includes(context.role_code) &&
    context.permissions.includes('users.manage');

  const canSecurityBackup =
    context.role_code === 'owner' && context.permissions.includes('settings.access');

  const options = [
    {
      id: 'deleted-accounts',
      label: 'Contas excluídas',
      allowed: context.permissions.includes('archives.manage'),
    },
    {
      id: 'requests',
      label: 'Solicitações',
      allowed:
        ['owner', 'admin'].includes(context.role_code) &&
        context.permissions.includes('requests.archives.manage') &&
        context.permissions.includes('requests.read'),
    },
    {
      id: 'records',
      label: 'Cadastros e referências',
      allowed: context.permissions.includes('archives.manage'),
    },
    {
      id: 'retention',
      label: 'Retenção documental',
      allowed:
        context.permissions.includes('archives.manage') &&
        ['owner', 'admin'].includes(context.role_code),
    },
    {
      id: 'security-backup',
      label: 'Segurança e Backup',
      allowed: canSecurityBackup,
    },
    { id: 'expired', label: 'Links expirados', allowed: canTeam },
    { id: 'accepted', label: 'Convites arquivados', allowed: canTeam },
    {
      id: 'departed',
      label: 'Contas da equipe excluídas',
      allowed: canTeam && context.role_code === 'owner',
    },
  ].filter(x => x.allowed);

  const current = options.some(x => x.id === tab) ? tab : options[0].id;

  return (
    <OperationLayout busy={busy} viewportLock>
      <div className="settings-main is-viewport-screen is-sub-screen">
        <div className="settings-header-row">
          <OperationHeading
            context={context}
            title="Arquivados"
            showRole={false}
            description="Registros preservados com seu histórico e permissões."
          />
          {contexts.length > 1 && (
            <label className="settings-office-select">
              <span>Escritório</span>
              <select
                disabled={busy}
                value={context.office_id}
                onChange={e => {
                  setSelected(e.target.value);
                  setTab('');
                }}
              >
                {contexts.map(c => (
                  <option key={c.office_id} value={c.office_id}>
                    {c.office_name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {options.length > 1 && (
          <div
            className="settings-tabs"
            role="tablist"
            aria-label="Tipos de arquivados"
          >
            {options.map(o => (
              <button
                key={o.id}
                type="button"
                role="tab"
                disabled={busy}
                aria-selected={current === o.id}
                onClick={() => setTab(o.id)}
              >
                {o.label}
              </button>
            ))}
          </div>
        )}

        <div className="settings-section-frame">
          {current === 'expired' ||
          current === 'accepted' ||
          current === 'departed' ? (
            <TeamLifecycleArchive
              key={context.office_id + current}
              office={context.office_id}
              kind={current}
            />
          ) : current === 'retention' ? (
            <RetentionSettingsPanel
              key={context.office_id}
              office={context.office_id}
              onPendingChange={setBusy}
            />
          ) : current === 'deleted-accounts' ? (
            <DeletedAccountsPanel
              key={context.office_id}
              office={context.office_id}
            />
          ) : current === 'requests' ? (
            <RequestArchivesPanel
              key={context.office_id}
              office={context.office_id}
              onPendingChange={setBusy}
              archiveOnly
            />
          ) : current === 'security-backup' ? (
            <SecurityBackupArchivePanel
              key={context.office_id}
              office={context.office_id}
            />
          ) : (
            <GovernancePage
              mode="archives"
              embedded
              officeId={context.office_id}
              onPendingChange={setBusy}
            />
          )}
        </div>
      </div>
    </OperationLayout>
  );
}
