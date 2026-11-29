import test from 'node:test';
import assert from 'node:assert/strict';
import type { AccessContext } from '../shared/access';
import {
  buildSettingsHubItems,
  isSettingsSectionAllowed,
  resolveEligibleSettingsContexts,
  settingsSectionDescription,
} from '../src/features/settings/settingsHubModel';

const fullOwnerContext: AccessContext = {
  office_id: 'off-1',
  user_id: 'u-owner',
  office_name: 'Escritório JN',
  display_name: 'Ana Paula',
  role_code: 'owner',
  permissions: [
    'foundation.access',
    'settings.access',
    'audit.read',
    'archives.manage',
    'users.manage',
    'categories.manage',
    'access.manage',
    'payments.providers.manage',
  ],
};

const employeeContext: AccessContext = {
  office_id: 'off-1',
  user_id: 'u-emp',
  office_name: 'Escritório JN',
  display_name: 'João',
  role_code: 'employee',
  permissions: ['foundation.access'],
};

const clientContext: AccessContext = {
  office_id: 'off-1',
  user_id: 'u-client',
  office_name: 'Escritório JN',
  display_name: 'Carlos',
  role_code: 'client',
  permissions: [],
};

test('buildSettingsHubItems replaces Importação and Continuidade with Segurança e Backup for full owner', () => {
  const items = buildSettingsHubItems(fullOwnerContext, false);
  const labels = items.map(i => i.label);
  assert.deepEqual(labels, [
    'Segurança e Backup',
    'Privacidade',
    'Auditoria',
    'Arquivados',
    'Equipe e convites',
    'Categorias',
    'Acessos',
    'Bancos e Pagamentos',
    'Conta',
  ]);
  assert.ok(!labels.includes('Importação'));
  assert.ok(!labels.includes('Continuidade'));
  assert.ok(items.every(i => i.description.length > 0));
});

test('buildSettingsHubItems restricts client portal strictly to Conta and Leis e privacidade', () => {
  const items = buildSettingsHubItems(clientContext, true);
  assert.deepEqual(
    items.map(i => i.label),
    ['Conta', 'Leis e privacidade'],
  );
  assert.equal(buildSettingsHubItems(clientContext, false).length, 0);
});

test('buildSettingsHubItems restricts unprivileged employee to Leis e privacidade and Conta', () => {
  const items = buildSettingsHubItems(employeeContext, false);
  assert.deepEqual(
    items.map(i => i.label),
    ['Leis e privacidade', 'Conta'],
  );
});

test('resolveEligibleSettingsContexts restricts securityBackup strictly to owner with settings.access', () => {
  const all = [fullOwnerContext, employeeContext, clientContext];

  const secTeam = resolveEligibleSettingsContexts(all, 'securityBackup', false);
  assert.deepEqual(
    secTeam.eligible.map(c => c.user_id),
    ['u-owner'],
  );

  const homeClient = resolveEligibleSettingsContexts(all, 'home', true);
  assert.deepEqual(
    homeClient.eligible.map(c => c.user_id),
    ['u-client'],
  );
});

test('isSettingsSectionAllowed blocks securityBackup for employee and allows it for owner', () => {
  const empItems = buildSettingsHubItems(employeeContext, false);
  assert.equal(isSettingsSectionAllowed('home', empItems), true);
  assert.equal(isSettingsSectionAllowed('securityBackup', empItems), false);
  assert.equal(isSettingsSectionAllowed('payments', empItems), false);

  const ownerItems = buildSettingsHubItems(fullOwnerContext, false);
  assert.equal(isSettingsSectionAllowed('securityBackup', ownerItems), true);
  assert.equal(isSettingsSectionAllowed('payments', ownerItems), true);
});

test('settingsSectionDescription returns official copy for Segurança e Backup and hubs', () => {
  assert.equal(
    settingsSectionDescription('home', false),
    'Organização, pessoas e regras do escritório.',
  );
  assert.equal(
    settingsSectionDescription('home', true),
    'Dados e preferências da sua conta.',
  );
  assert.ok(settingsSectionDescription('securityBackup', false)?.includes('Google Drive'));
  assert.equal(settingsSectionDescription('privacy', false), undefined);
});
