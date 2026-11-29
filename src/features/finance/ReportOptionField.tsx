import { useEffect, useState } from 'react';
import type { ReportOptionKind, ReportOptions } from '../../../shared/finance19';
import {
  CASH_LIST_AUTO_LOAD_CAP,
  CASH_LIST_BATCH_SIZE,
  collectPaginatedItems,
} from '../cash/cashListModel';
import { financeApi, financeError, type FinanceError } from './api';

type Props = {
  office: string;
  kind: ReportOptionKind;
  label: string;
  value: string | null;
  selectedLabel: string;
  disabled: boolean;
  onSelect: (id: string | null, label: string) => void;
  onDenied: (e: FinanceError) => void;
};

export function ReportOptionField({
  office,
  kind,
  label,
  value,
  selectedLabel,
  disabled,
  onSelect,
  onDenied,
}: Props) {
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [data, setData] = useState<ReportOptions>();
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(query.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const c = new AbortController();
    setReading(true);

    void collectPaginatedItems({
      fetchPage: (targetPage, signal) =>
        financeApi.reportOptions(office, kind, search, targetPage, signal),
      getItems: page => page.items,
      getTotal: page => page.total,
      getKey: option => option.id,
      pageSize: CASH_LIST_BATCH_SIZE,
      maxItems: CASH_LIST_AUTO_LOAD_CAP,
      signal: c.signal,
      isFatalError: cause => {
        const st = financeError(cause).status;
        return st === 401 || st === 403 || st === 404;
      },
      onProgress: progress => {
        if (!c.signal.aborted) {
          setData({
            ...progress.firstPage,
            items: progress.items,
            total: progress.total,
            page: 1,
          });
          setError('');
        }
      },
    })
      .then(result => {
        if (!c.signal.aborted) {
          setData({
            ...result.firstPage,
            items: result.items,
            total: result.total,
            page: 1,
          });
          setError('');
        }
      })
      .catch(cause => {
        if (!c.signal.aborted) {
          const e = financeError(cause);
          setError(e.message);
          if ([401, 403, 404].includes(e.status)) {
            setData(undefined);
            onDenied(e);
          }
        }
      })
      .finally(() => {
        if (!c.signal.aborted) setReading(false);
      });

    return () => c.abort();
  }, [office, kind, search, onDenied]);

  return (
    <div className="finance19-option">
      <label className="team-field">
        Pesquisar {label.toLocaleLowerCase('pt-BR')}
        <input
          value={query}
          disabled={disabled}
          maxLength={120}
          onChange={e => setQuery(e.target.value)}
        />
      </label>
      <label className="team-field">
        {label}
        <select
          value={value ?? ''}
          disabled={disabled || reading}
          onChange={e =>
            onSelect(
              e.target.value || null,
              data?.items.find(o => o.id === e.target.value)?.label ?? '',
            )
          }
        >
          <option value="">Todos</option>
          {value && !data?.items.some(o => o.id === value) && (
            <option value={value}>{selectedLabel || 'Opção selecionada'}</option>
          )}
          {data?.items.map(o => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      {error && (
        <p role="alert" className="form-feedback error">
          {error}
        </p>
      )}
    </div>
  );
}
