// Classes partagées des contrôles de formulaire et des boutons.
// Une seule définition par variante : toute évolution visuelle se fait ici, pour toutes les pages.

const fieldBase =
  'w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3 py-2 text-sm font-normal text-slate-100 shadow-inner shadow-black/20 outline-none transition placeholder:text-slate-500 hover:border-slate-600 focus:border-cyan-400 focus:bg-slate-950 focus:ring-4 focus:ring-cyan-400/15 disabled:cursor-not-allowed disabled:opacity-60';

/** Champ, liste ou zone de texte, sans marge. */
export const fieldClass = fieldBase;

/** Champ placé sous son libellé (marge haute courte). */
export const inputClass = `mt-1 ${fieldBase}`;

/** Liste compacte, dans une cellule de tableau. */
export const compactFieldClass =
  'rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-sm font-normal text-slate-100 outline-none transition hover:border-slate-600 focus:border-cyan-400 focus:bg-slate-950 focus:ring-4 focus:ring-cyan-400/15 disabled:cursor-not-allowed disabled:opacity-60';

/** Sélecteur de fichier. */
export const fileInputClass =
  'mt-2 block w-full rounded-lg border border-dashed border-slate-700 bg-slate-950 px-3 py-2 text-sm font-normal text-slate-300 transition hover:border-slate-500 file:mr-4 file:rounded-md file:border-0 file:bg-slate-800 file:px-3 file:py-2 file:text-sm file:font-medium file:text-slate-100 hover:file:bg-slate-700';

/** Libellé d'un champ (le champ est placé dans le libellé ; il reprend une graisse normale). */
export const labelClass = 'block text-sm font-medium text-slate-300';

// Effets : léger soulèvement au survol, enfoncement au clic, halo coloré ; neutralisés si désactivé
// et réduits par prefers-reduced-motion (index.css).
const buttonBase =
  'inline-flex items-center justify-center gap-2 rounded-lg font-semibold transition duration-200 ease-out hover:-translate-y-px active:translate-y-0 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0 disabled:active:scale-100';
const regular = 'px-4 py-2 text-sm';
const small = 'px-3 py-1.5 text-xs';

const primary = 'btn-shine bg-gradient-to-r from-cyan-400 to-sky-400 text-slate-950 shadow-lg shadow-cyan-500/20 hover:shadow-cyan-400/40 hover:brightness-110 focus-visible:ring-cyan-400 disabled:shadow-none disabled:hover:brightness-100';
const secondary = 'border border-slate-700 bg-slate-900/70 text-slate-200 shadow-sm backdrop-blur hover:border-cyan-400/40 hover:bg-slate-800/80 hover:text-white hover:shadow-md hover:shadow-cyan-500/10 focus-visible:ring-slate-400 disabled:hover:border-slate-700 disabled:hover:bg-slate-900/70 disabled:hover:shadow-sm';
const danger = 'border border-rose-700/70 bg-rose-500/5 text-rose-200 hover:border-rose-400 hover:bg-rose-500/15 hover:shadow-md hover:shadow-rose-500/20 focus-visible:ring-rose-400';
const warning = 'border border-amber-500/70 bg-amber-500/5 text-amber-200 hover:border-amber-400 hover:bg-amber-500/15 hover:shadow-md hover:shadow-amber-500/20 focus-visible:ring-amber-400';

/** Action principale d'un formulaire ou d'une page. */
export const buttonPrimary = `${buttonBase} ${regular} ${primary}`;
/** Action secondaire (effacer, charger plus, pagination). */
export const buttonSecondary = `${buttonBase} ${regular} ${secondary}`;
/** Action irréversible ou destructive. */
export const buttonDanger = `${buttonBase} ${regular} ${danger}`;
/** Action qui modifie un état clos (ex. rouvrir une alerte). */
export const buttonWarning = `${buttonBase} ${regular} ${warning}`;

export const buttonPrimarySmall = `${buttonBase} ${small} ${primary}`;
export const buttonSecondarySmall = `${buttonBase} ${small} ${secondary}`;
export const buttonDangerSmall = `${buttonBase} ${small} ${danger}`;

// Actions de tableau réduites à une icône : le nom accessible et l'infobulle (aria-label, title) sont obligatoires.
const iconAction = 'inline-grid h-9 w-9 place-items-center rounded-lg border outline-none transition focus-visible:ring-2 disabled:cursor-wait disabled:opacity-60';
export const iconViewClass = `${iconAction} border-cyan-400/25 bg-cyan-400/[0.07] text-cyan-300 hover:border-cyan-300/60 hover:bg-cyan-400/15 hover:text-cyan-100 focus-visible:ring-cyan-400`;
export const iconDangerClass = `${iconAction} border-rose-400/25 bg-rose-400/[0.07] text-rose-300 hover:border-rose-300/60 hover:bg-rose-400/15 hover:text-rose-100 focus-visible:ring-rose-400`;

// Tableaux : convention unique (en-têtes en casse normale, sans majuscules intégrales).
// La largeur minimale reste propre à chaque tableau (défilement horizontal sur petit écran).

export const tableClass = 'w-full border-collapse text-left text-sm';
export const tableHeadRowClass = 'border-b border-slate-800';
/** Cellule d'en-tête : à utiliser avec scope="col". */
export const thClass = 'whitespace-nowrap px-3 py-3 text-xs font-semibold text-slate-400';
export const tableRowClass = 'border-b border-slate-800/70 transition-colors last:border-0 hover:bg-cyan-400/[0.04]';

/** Panneau translucide (« verre ») : conteneur standard des sections et des cartes. */
export const panelClass = 'surface p-5';
/** Panneau qui s'éclaire au survol (cartes cliquables ou indicateurs). */
export const panelHoverClass = 'surface surface-hover p-5';

/** Titre de section dans une page (h2) : une seule taille pour toute l'application. */
export const sectionTitleClass = 'text-lg font-semibold text-white';

/**
 * Conteneur de tableau défilant horizontalement sur petit écran. Une ombre apparaît sur le bord
 * où il reste des colonnes à faire défiler (index.css, .table-scroll).
 */
export const tableScrollClass = 'table-scroll';
