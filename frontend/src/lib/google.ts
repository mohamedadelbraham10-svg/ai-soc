// Mission AUTH-02 : retour de Google. Le serveur redirige vers une page du site avec ?google=<résultat>.

/** Résultat présent dans l'adresse actuelle, ou chaîne vide. */
export function googleResult(): string {
  return new URLSearchParams(window.location.search).get('google') ?? '';
}

/** Retire le résultat de la barre d'adresse : un rechargement ne doit pas réafficher le message. */
export function clearGoogleResult(): void {
  if (googleResult()) window.history.replaceState(window.history.state, '', window.location.pathname);
}

/** Quitte le site pour la page de Google. Seules les adresses web sont acceptées. */
export function goTo(url: string): void {
  if (!/^https?:\/\//.test(url)) throw new Error('Adresse de connexion invalide.');
  window.location.assign(url);
}
