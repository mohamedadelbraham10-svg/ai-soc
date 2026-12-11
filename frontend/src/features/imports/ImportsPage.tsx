import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { PageHeader } from '../../components/ui';
import {
  fetchImports,
  fetchImportProfiles,
  uploadImport,
  type ImportFormat,
  type ImportProfile,
  type ImportProfileDescription,
  type ImportRecord,
} from './importsApi';
import { buttonPrimary, buttonSecondary, fieldClass, fileInputClass, labelClass, tableClass, tableHeadRowClass, tableRowClass, thClass } from '../../components/styles';
import { ImportStatusBadge } from '../../components/badges';
import { formatFileSize, formatInteger } from '../../lib/format';

const maxFileBytes = 25 * 1024 * 1024;

const profileLabels: Record<ImportProfile, string> = {
  'network-flow-v1': 'Flux réseau v1',
  'security-event-v1': 'Événement de sécurité v1',
};

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
}

export default function ImportsPage() {
  const { user } = useAuth();
  const canImport = user?.role === 'admin' || user?.role === 'analyst';
  const [profiles, setProfiles] = useState<ImportProfileDescription[]>([]);
  const [imports, setImports] = useState<ImportRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [logicalName, setLogicalName] = useState('');
  const [profile, setProfile] = useState<ImportProfile>('network-flow-v1');
  const [format, setFormat] = useState<ImportFormat>('csv');
  const [file, setFile] = useState<File | null>(null);
  const [fileInputKey, setFileInputKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [pageError, setPageError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [fileError, setFileError] = useState('');

  const selectedProfile = useMemo(() => profiles.find((item) => item.id === profile), [profiles, profile]);

  const loadFirstPage = useCallback(async () => {
    const [availableProfiles, page] = await Promise.all([fetchImportProfiles(), fetchImports()]);
    setProfiles(availableProfiles);
    setImports(page.imports);
    setNextCursor(page.nextCursor);
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([fetchImportProfiles(), fetchImports()])
      .then(([availableProfiles, page]) => {
        if (!active) return;
        setProfiles(availableProfiles);
        setImports(page.imports);
        setNextCursor(page.nextCursor);
      })
      .catch(() => {
        if (active) setPageError('Impossible de charger les imports. Réessaie.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  async function loadMore() {
    if (!nextCursor) return;
    setPageError('');
    try {
      const page = await fetchImports(nextCursor);
      setImports((current) => [...current, ...page.imports]);
      setNextCursor(page.nextCursor);
    } catch {
      setPageError('Impossible de charger la page suivante. Réessaie.');
    }
  }

  function handleFileChange(selected: File | undefined) {
    setFileError('');
    setFile(selected ?? null);
    if (!selected) return;
    if (selected.size > maxFileBytes) {
      setFileError('Le fichier dépasse la limite de 25 Mio.');
      return;
    }
    const lowerName = selected.name.toLowerCase();
    if (lowerName.endsWith('.zip')) {
      setFileError('Les fichiers ZIP ne sont pas acceptés.');
      return;
    }
    if (logicalName.trim().length === 0) {
      setLogicalName(selected.name.replace(/\.(csv|jsonl)$/i, '').slice(0, 120));
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPageError('');
    setSuccessMessage('');
    setFileError('');
    if (!file) {
      setFileError('Choisis un fichier à importer.');
      return;
    }
    if (file.size > maxFileBytes) {
      setFileError('Le fichier dépasse la limite de 25 Mio.');
      return;
    }

    setSubmitting(true);
    try {
      const response = await uploadImport({
        logicalName: logicalName.trim(),
        format,
        profile,
        file,
      });
      setSuccessMessage(
        response.import.status === 'completed_with_errors'
          ? `Import terminé : ${formatInteger(response.import.acceptedCount)} enregistrement(s) accepté(s), ${formatInteger(response.import.rejectedCount)} rejeté(s).`
          : `${formatInteger(response.import.acceptedCount)} enregistrement(s) importé(s).`,
      );
      setFile(null);
      setFileInputKey((key) => key + 1);
      setLogicalName('');
      await loadFirstPage();
    } catch (error) {
      setPageError(error instanceof ApiError ? error.message : 'L’import a échoué. Réessaie.');
      await loadFirstPage().catch(() => undefined);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        eyebrow="Investigation"
        title="Imports de données"
        description={<p>Importez des événements réseau et de sécurité au format CSV UTF-8 ou JSON Lines UTF-8. Les données sont validées et normalisées par le serveur avant leur enregistrement.</p>}
      />

      {canImport ? (
        <section className="mt-8 surface p-5 sm:p-7">
          <h2 className="text-xl font-semibold">Nouvel import</h2>
          <p className="mt-1 text-sm text-slate-400">Taille maximale : 25 Mio · 100 000 enregistrements · ZIP refusés.</p>
          <form className="mt-6 grid gap-5 md:grid-cols-2" onSubmit={submit}>
            <label className={labelClass} htmlFor="logical-name">
              Nom logique
              <input
                id="logical-name"
                className={`${fieldClass} mt-2`}
                maxLength={120}
                onChange={(event) => setLogicalName(event.target.value)}
                required
                value={logicalName}
              />
            </label>
            <label className={labelClass} htmlFor="profile">
              Profil de données
              <select
                id="profile"
                className={`${fieldClass} mt-2`}
                onChange={(event) => setProfile(event.target.value as ImportProfile)}
                value={profile}
              >
                {profiles.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            </label>
            <label className={labelClass} htmlFor="format">
              Format déclaré
              <select
                id="format"
                className={`${fieldClass} mt-2`}
                onChange={(event) => setFormat(event.target.value as ImportFormat)}
                value={format}
              >
                <option value="csv">CSV UTF-8</option>
                <option value="jsonl">JSON Lines UTF-8</option>
              </select>
            </label>
            <label className={labelClass} htmlFor="import-file">
              Fichier
              <input
                key={fileInputKey}
                id="import-file"
                accept=".csv,.jsonl,text/csv,application/jsonl"
                className={fileInputClass}
                onChange={(event) => handleFileChange(event.target.files?.[0])}
                type="file"
              />
            </label>

            {selectedProfile && (
              <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-4 text-xs leading-5 text-slate-400 md:col-span-2">
                <p><span className="font-semibold text-slate-200">Colonnes requises :</span> {selectedProfile.requiredFields.join(', ')}</p>
                <p><span className="font-semibold text-slate-200">Colonnes facultatives :</span> {selectedProfile.optionalFields.join(', ')}</p>
              </div>
            )}

            {file && <p className="text-sm text-slate-400 md:col-span-2">Fichier sélectionné : {file.name} ({formatFileSize(file.size)}).</p>}
            {fileError && <p className="text-sm text-rose-300 md:col-span-2" role="alert">{fileError}</p>}
            {pageError && <p className="text-sm text-rose-300 md:col-span-2" role="alert">{pageError}</p>}
            {successMessage && <p className="text-sm text-emerald-300 md:col-span-2" role="status">{successMessage}</p>}

            <div className="md:col-span-2">
              <button
                className={buttonPrimary}
                disabled={submitting || !file || Boolean(fileError) || logicalName.trim().length === 0}
                type="submit"
              >
                {submitting ? 'Validation et import en cours…' : 'Importer le fichier'}
              </button>
            </div>
          </form>
        </section>
      ) : (
        <p className="mt-8 surface p-5 text-sm text-slate-300">
          Ton rôle permet la consultation de l’historique, mais pas l’envoi de fichiers.
        </p>
      )}

      <section className="mt-8 surface p-5 sm:p-7">
        <h2 className="text-xl font-semibold">Historique</h2>
        {pageError && !canImport && <p className="mt-3 text-sm text-rose-300" role="alert">{pageError}</p>}
        {loading ? (
          <p className="mt-4 text-sm text-slate-400" role="status">Chargement des imports…</p>
        ) : imports.length === 0 ? (
          <p className="mt-4 text-sm text-slate-400">Aucun import enregistré.</p>
        ) : (
          <div className="mt-5 overflow-x-auto">
            <table aria-label="Historique des imports" className={`${tableClass} min-w-[760px]`}>
              <thead>
                <tr className={tableHeadRowClass}>
                  <th className={thClass} scope="col">Nom</th>
                  <th className={thClass} scope="col">Profil / format</th>
                  <th className={thClass} scope="col">Date</th>
                  <th className={thClass} scope="col">Lignes</th>
                  <th className={thClass} scope="col">Statut</th>
                  <th className={thClass} scope="col">Détails</th>
                </tr>
              </thead>
              <tbody>
                {imports.map((item) => (
                  <tr className={`${tableRowClass} align-top`} key={item.id}>
                    <td className="px-3 py-4 font-medium">{item.logicalName}</td>
                    <td className="px-3 py-4 text-slate-300">{profileLabels[item.profile]}<br /><span className="text-xs uppercase text-slate-500">{item.format}</span></td>
                    <td className="px-3 py-4 text-slate-300">{formatDate(item.createdAt)}</td>
                    <td className="px-3 py-4 text-slate-300">{formatInteger(item.acceptedCount)} acceptée(s)<br />{formatInteger(item.rejectedCount)} rejetée(s)</td>
                    <td className="px-3 py-4"><ImportStatusBadge status={item.status} /></td>
                    <td className="px-3 py-4">
                      <details>
                        <summary className="cursor-pointer text-cyan-300">{item.errorCount ? `${formatInteger(item.errorCount)} erreur(s)` : 'Résumé'}</summary>
                        <div className="mt-2 max-w-sm space-y-2 text-xs text-slate-400">
                          <p>Créateur : {item.createdBy.slice(0, 8)} · Taille : {formatFileSize(item.fileSizeBytes)}</p>
                          {item.errors.map((error, index) => (
                            <p className="rounded border border-slate-800 p-2" key={`${error.recordNumber ?? 'file'}-${index}`}>
                              {error.lineNumber ? `Ligne ${error.lineNumber}` : error.recordNumber ? `Enregistrement ${error.recordNumber}` : 'Fichier'}
                              {error.field ? ` · ${error.field}` : ''}: {error.message}
                            </p>
                          ))}
                          {item.errorsTruncated && <p>D’autres erreurs ne sont pas affichées.</p>}
                        </div>
                      </details>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {nextCursor && <button className={`${buttonSecondary} mt-5`} onClick={loadMore} type="button">Charger plus</button>}
      </section>
    </div>
  );
}
