import { useEffect, useState } from 'react';
import { Database, HardDrive, RefreshCw, ShieldAlert } from 'lucide-react';
import {
  formatBytesPtBr,
  type SecurityBackupArchivedState,
} from '../../../shared/securityBackup';
import { securityBackupApi } from './securityBackupApi';
import './securityBackup.css';

type ArchiveKind = 'events' | 'cleanups' | 'backups';

const CATEGORY_LABELS: Record<string, string> = {
  expired_invitations: 'Convites expirados/revogados',
  old_read_notifications: 'Notificações lidas antigas',
  archived_temp_logs: 'Logs e comandos antigos',
};

function formatDatePtBr(iso: string | null | undefined): string {
  if (!iso) return 'Não registrado';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'Não registrado';
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(new Date(ms));
}

export function SecurityBackupArchivePanel({ office }: { office: string }) {
  const [kind, setKind] = useState<ArchiveKind>('events');
  const [data, setData] = useState<SecurityBackupArchivedState>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    void securityBackupApi
      .listArchived(office, controller.signal)
      .then(res => {
        if (!controller.signal.aborted) setData(res);
      })
      .catch(err => {
        if (!controller.signal.aborted) {
          setError(
            err instanceof Error
              ? err.message
              : 'Não foi possível consultar os arquivados de Segurança e Backup.',
          );
        }
      });
    return () => controller.abort();
  }, [office, revision]);

  return (
    <section className="sb-archive-panel" aria-label="Arquivados de Segurança e Backup">
      <div className="sb-card-head">
        <h2>Segurança e Backup arquivados</h2>
        <button
          type="button"
          className="sb-archive-btn"
          onClick={() => setRevision(n => n + 1)}
        >
          <RefreshCw size={13} aria-hidden="true" /> Atualizar
        </button>
      </div>

      <div
        className="sb-archive-subtabs"
        role="tablist"
        aria-label="Categorias arquivadas de Segurança e Backup"
      >
        <button
          type="button"
          role="tab"
          aria-selected={kind === 'events'}
          onClick={() => setKind('events')}
        >
          <ShieldAlert size={13} aria-hidden="true" />
          Eventos de segurança ({data?.events_total ?? 0})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={kind === 'cleanups'}
          onClick={() => setKind('cleanups')}
        >
          <HardDrive size={13} aria-hidden="true" />
          Histórico de limpezas ({data?.cleanups_total ?? 0})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={kind === 'backups'}
          onClick={() => setKind('backups')}
        >
          <Database size={13} aria-hidden="true" />
          Backups arquivados ({data?.backups_total ?? 0})
        </button>
      </div>

      {error && (
        <p role="alert" className="form-feedback error" style={{ margin: 0 }}>
          {error}
        </p>
      )}

      {kind === 'events' && (
        <>
          <div className="sb-scroll-list">
            {data && data.events.length > 0 ? (
              <ul className="sb-event-list">
                {data.events.map(ev => (
                  <li key={ev.id} className="sb-event-item">
                    <div className="sb-event-main">
                      <strong>{ev.summary}</strong>
                      <small>
                        Ocorrido em {formatDatePtBr(ev.occurred_at)} · Arquivado em{' '}
                        {formatDatePtBr(ev.archived_at)}
                        {ev.archived_by_name ? ` por ${ev.archived_by_name}` : ''}
                      </small>
                    </div>
                    <span className={`sb-tag is-${ev.severity}`}>
                      {ev.severity === 'critical'
                        ? 'Crítico'
                        : ev.severity === 'warning'
                          ? 'Atenção'
                          : 'Registro'}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="sb-empty">
                Nenhum evento de segurança arquivado ainda. Use &ldquo;Enviar para arquivados&rdquo; em Segurança e Backup para organizar os eventos aqui.
              </p>
            )}
          </div>
          <div className="settings-list-footer">
            <span>
              {data?.events_total ?? 0}{' '}
              {(data?.events_total ?? 0) === 1
                ? 'evento arquivado'
                : 'eventos arquivados'}
            </span>
          </div>
        </>
      )}

      {kind === 'cleanups' && (
        <>
          <div className="sb-scroll-list">
            {data && data.cleanups.length > 0 ? (
              <ul className="sb-event-list">
                {data.cleanups.map(run => (
                  <li key={run.id} className="sb-event-item">
                    <div className="sb-event-main">
                      <strong>
                        {run.removed_items} registro(s) removido(s) ·{' '}
                        {formatBytesPtBr(run.freed_bytes)}
                      </strong>
                      <small>
                        Executada em {formatDatePtBr(run.created_at)}
                        {run.categories.length > 0
                          ? ` · ${run.categories.map(c => CATEGORY_LABELS[c] ?? c).join(', ')}`
                          : ''}
                        {run.verified_backup_sha256
                          ? ` · Backup SHA ${run.verified_backup_sha256.slice(0, 10)}`
                          : ''}
                      </small>
                      <small>
                        Arquivado em {formatDatePtBr(run.archived_at)}
                        {run.archived_by_name ? ` por ${run.archived_by_name}` : ''}
                      </small>
                    </div>
                    <span className="sb-tag is-verified">Concluída</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="sb-empty">
                Nenhum histórico de limpeza arquivado ainda. Envie registros concluídos a partir de Segurança e Backup → Limpeza do banco.
              </p>
            )}
          </div>
          <div className="settings-list-footer">
            <span>
              {data?.cleanups_total ?? 0}{' '}
              {(data?.cleanups_total ?? 0) === 1
                ? 'limpeza arquivada'
                : 'limpezas arquivadas'}
            </span>
          </div>
        </>
      )}

      {kind === 'backups' && (
        <>
          <div className="sb-scroll-list">
            {data && data.backups.length > 0 ? (
              <ul className="sb-backup-list">
                {data.backups.map(backup => (
                  <li key={backup.id} className="sb-backup-row">
                    <div className="sb-backup-meta">
                      <div className="sb-backup-title">
                        <strong>{backup.file_name}</strong>
                        <span
                          className={`sb-tag ${
                            backup.status === 'verified'
                              ? 'is-verified'
                              : backup.status === 'uploaded'
                                ? 'is-warning'
                                : 'is-failed'
                          }`}
                        >
                          {backup.status === 'verified'
                            ? 'SHA-256 verificado'
                            : backup.status === 'uploaded'
                              ? 'A verificar'
                              : 'Falha'}
                        </span>
                        {backup.encrypted && <span className="sb-tag is-ok">AES-256</span>}
                      </div>
                      <span className="sb-backup-sub">
                        Gerado em {formatDatePtBr(backup.created_at)} · {backup.records_count}{' '}
                        registros · {formatBytesPtBr(backup.stored_bytes)} ·{' '}
                        <span className="sb-hash">SHA {backup.sha256.slice(0, 12)}</span>
                      </span>
                      <span className="sb-backup-sub">
                        Arquivado em {formatDatePtBr(backup.archived_at)}
                        {backup.archived_by_name ? ` por ${backup.archived_by_name}` : ''}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="sb-empty">
                Nenhum registro de backup arquivado ainda.
              </p>
            )}
          </div>
          <div className="settings-list-footer">
            <span>
              {data?.backups_total ?? 0}{' '}
              {(data?.backups_total ?? 0) === 1
                ? 'backup arquivado'
                : 'backups arquivados'}
            </span>
          </div>
        </>
      )}
    </section>
  );
}
