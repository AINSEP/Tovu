import { createDictionaryTranslator } from "@jini-ai/core/text";
import { COMMON_I18N } from "@/lib/i18n-common";

/**
 * @file The Site key recovery card's sentences that only Tovu shows; every other word on the card
 * comes from the shared security dictionary.
 */

export const UNREADABLE_VALUES_KEY = "Saved values that neither key could open: {count}. They were left as they were.";

const SITE_KEY_RECOVERY_DICT: Record<string, Record<string, string>> = {
  es: { [UNREADABLE_VALUES_KEY]: "Valores guardados que ninguna de las dos claves pudo abrir: {count}. Se dejaron como estaban." },
  de: { [UNREADABLE_VALUES_KEY]: "Gespeicherte Werte, die keiner der beiden Schlüssel öffnen konnte: {count}. Sie wurden unverändert gelassen." },
  fr: { [UNREADABLE_VALUES_KEY]: "Valeurs enregistrées qu’aucune des deux clés n’a pu ouvrir : {count}. Elles sont restées telles quelles." },
  it: { [UNREADABLE_VALUES_KEY]: "Valori salvati che nessuna delle due chiavi ha potuto aprire: {count}. Sono stati lasciati com’erano." },
  "pt-BR": { [UNREADABLE_VALUES_KEY]: "Valores salvos que nenhuma das duas chaves conseguiu abrir: {count}. Eles foram deixados como estavam." },
  pl: { [UNREADABLE_VALUES_KEY]: "Zapisane wartości, których nie otworzył żaden z dwóch kluczy: {count}. Pozostawiono je bez zmian." },
  hu: { [UNREADABLE_VALUES_KEY]: "Mentett értékek, amelyeket egyik kulcs sem tudott megnyitni: {count}. Változatlanul maradtak." },
  tr: { [UNREADABLE_VALUES_KEY]: "İki anahtarın da açamadığı kayıtlı değerler: {count}. Olduğu gibi bırakıldılar." },
  ru: { [UNREADABLE_VALUES_KEY]: "Сохранённые значения, которые не открылись ни одним из двух ключей: {count}. Они оставлены без изменений." },
  uk: { [UNREADABLE_VALUES_KEY]: "Збережені значення, які не вдалося відкрити жодним із двох ключів: {count}. Їх залишено без змін." },
  id: { [UNREADABLE_VALUES_KEY]: "Nilai tersimpan yang tidak dapat dibuka oleh kedua kunci: {count}. Nilai tersebut dibiarkan apa adanya." },
  ar: { [UNREADABLE_VALUES_KEY]: "القيم المحفوظة التي لم يتمكن أي من المفتاحين من فتحها: {count}. تُركت كما هي." },
  fa: { [UNREADABLE_VALUES_KEY]: "مقادیر ذخیره‌شده‌ای که هیچ‌یک از دو کلید نتوانست باز کند: {count}. بدون تغییر باقی ماندند." },
  hi: { [UNREADABLE_VALUES_KEY]: "सहेजे गए मान जिन्हें दोनों में से कोई भी कुंजी नहीं खोल सकी: {count}। उन्हें जैसा था वैसा ही छोड़ दिया गया।" },
  bn: { [UNREADABLE_VALUES_KEY]: "যে সংরক্ষিত মানগুলো দুটি কী-র কোনোটি খুলতে পারেনি: {count}। সেগুলো যেমন ছিল তেমনই রাখা হয়েছে।" },
  ur: { [UNREADABLE_VALUES_KEY]: "محفوظ شدہ اقدار جنہیں دونوں میں سے کوئی کلید نہیں کھول سکی: {count}۔ انہیں ویسے ہی چھوڑ دیا گیا۔" },
  ja: { [UNREADABLE_VALUES_KEY]: "どちらのキーでも開けなかった保存済みの値: {count}。そのまま残しています。" },
  ko: { [UNREADABLE_VALUES_KEY]: "두 키 모두로 열 수 없었던 저장된 값: {count}. 그대로 두었습니다." },
  th: { [UNREADABLE_VALUES_KEY]: "ค่าที่บันทึกไว้ซึ่งกุญแจทั้งสองเปิดไม่ได้: {count} โดยยังคงไว้ตามเดิม" },
  "zh-CN": { [UNREADABLE_VALUES_KEY]: "两个密钥都无法打开的已保存值：{count}。这些值保持原样。" },
  "zh-TW": { [UNREADABLE_VALUES_KEY]: "兩個金鑰都無法開啟的已儲存值：{count}。這些值保持原狀。" },
};

/** Exported so the untranslated-copy check can read `t.dictionary`; shared words fall back to `COMMON_I18N`. */
export const t = createDictionaryTranslator({ featureDictionary: SITE_KEY_RECOVERY_DICT }, { commonDictionary: COMMON_I18N });

export function tSiteKeyRecovery({ locale, key }: { locale: string; key: typeof UNREADABLE_VALUES_KEY }, _optional: Record<string, never> = {}): string {
  return t({ locale, key });
}
