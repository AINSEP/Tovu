import { createDictionaryTranslator } from "@jini-ai/core/text";
import { COMMON_I18N } from "../../lib/i18n-common";

/** Strings of the "theme needs plugins" review. Spanish only for now, so it is not part of `THEMES_DICT`,
 *  whose locales must all carry the same keys; every other language shows the English text. */
const THEME_BUNDLE_DICT: Record<string, Record<string, string>> = {
  es: {
    "Turn on {name}?": "¿Activar {name}?",
    "This theme works together with these plugins. Turning it on turns them on too.": "Este tema funciona junto con estos plugins. Al activarlo, también se activan.",
    "Already on": "Ya está activado",
    "Will be turned on": "Se activará",
    "Not installed yet. Add its file below.": "Aún no está instalado. Añade su archivo abajo.",
    "Not installed yet.": "Aún no está instalado.",
    "Version {version} is installed, but this theme needs {range}.": "Está instalada la versión {version}, pero este tema necesita {range}.",
    "{name} already does this job. Turn it off on the Plugins page first.": "{name} ya hace este trabajo. Desactívalo primero en la página de Plugins.",
    "This plugin has a problem. Open the Plugins page to see it.": "Este plugin tiene un problema. Ábrelo en la página de Plugins para verlo.",
    "This server does not accept plugin files, so the plugin has to be added another way.": "Este servidor no acepta archivos de plugins, así que hay que añadir el plugin de otra forma.",
    "Turn on theme and plugins": "Activar tema y plugins",
    "Turning on…": "Activando…",
    "Keep current theme": "Conservar el tema actual",
    "It stays off until you turn on this theme.": "Permanece desactivado hasta que actives este tema.",
    "Close": "Cerrar",
    "Could not check which plugins this theme needs.": "No se pudo comprobar qué plugins necesita este tema.",
    "Could not switch to this theme.": "No se pudo cambiar a este tema.",
    "Something changed since you opened this. Check the list again.": "Algo cambió desde que abriste esto. Revisa la lista de nuevo.",
  },
};

export const translateThemeBundle = createDictionaryTranslator({ featureDictionary: THEME_BUNDLE_DICT }, { commonDictionary: COMMON_I18N });
