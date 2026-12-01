const english = {
  createTitle: 'Create this site?',
  switchTitle: 'Activate this site?',
  create: 'Create site',
  switch: 'Activate site',
  site: 'Site',
  action: 'Action',
  openNow: 'Open the site now if the dev supervisor is available',
  saveChoice: 'Save the choice for the next launch',
  credentials: 'New site credentials',
  credentialsHint: 'Enter a custom admin password or plugin access tokens. Leave any field blank to skip it.',
  adminPassword: 'Admin password',
  pluginToken: '{plugin} access token',
  invalidInput: 'Choose site creation or list the token sign-in plugins. Enter credentials in the secure form.',
  saveFailure: 'Could not create the site with the submitted credentials.',
};

const spanish: typeof english = {
  createTitle: '¿Crear este sitio?',
  switchTitle: '¿Activar este sitio?',
  create: 'Crear sitio',
  switch: 'Activar sitio',
  site: 'Sitio',
  action: 'Acción',
  openNow: 'Abrir el sitio ahora si el supervisor de desarrollo está disponible',
  saveChoice: 'Guardar la selección para el próximo inicio',
  credentials: 'Credenciales del nuevo sitio',
  credentialsHint: 'Introduce una contraseña de administración o tokens de acceso. Deja en blanco los campos que quieras omitir.',
  adminPassword: 'Contraseña de administración',
  pluginToken: 'Token de acceso de {plugin}',
  invalidInput: 'Elige crear el sitio o listar los complementos con acceso por token. Introduce las credenciales en el formulario seguro.',
  saveFailure: 'No se pudo crear el sitio con las credenciales introducidas.',
};

export function sitesToolCopy({ locale }: { locale: string }, _optional = {}): typeof english {
  return locale.toLowerCase().split('-')[0] === 'es' ? spanish : english;
}
