import type { Server } from 'node:http';

/** Ouvre le port sur ce poste uniquement ; échoue avec un message clair si c'est impossible. */
export function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException): void => {
      if (error.code === 'EADDRINUSE') {
        reject(new Error(`Le port ${port} est déjà utilisé : un backend tourne peut-être déjà. Arrête-le, ou choisis un autre PORT.`));
      } else if (error.code === 'EACCES') {
        reject(new Error(`Le port ${port} est refusé par le système. Choisis un autre PORT.`));
      } else {
        reject(error);
      }
    };
    server.once('error', onError);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', onError);
      resolve();
    });
  });
}
