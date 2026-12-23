import { tSecurity } from "@/lib/i18n-common";

/**
 * @file The Site key recovery card's sentences that only Tovu shows; every other word on the card
 * comes from the shared security dictionary.
 */

export const UNREADABLE_VALUES_KEY = "Saved values that neither key could open: {count}. They were left as they were.";

const UNREADABLE_VALUES: Record<string, string> = {
  es: "Valores guardados que ninguna de las dos claves pudo abrir: {count}. Se dejaron como estaban.",
  de: "Gespeicherte Werte, die keiner der beiden Schlüssel öffnen konnte: {count}. Sie wurden unverändert gelassen.",
  fr: "Valeurs enregistrées qu’aucune des deux clés n’a pu ouvrir : {count}. Elles sont restées telles quelles.",
  it: "Valori salvati che nessuna delle due chiavi ha potuto aprire: {count}. Sono stati lasciati com’erano.",
  "pt-BR": "Valores salvos que nenhuma das duas chaves conseguiu abrir: {count}. Eles foram deixados como estavam.",
  pl: "Zapisane wartości, których nie otworzył żaden z dwóch kluczy: {count}. Pozostawiono je bez zmian.",
  hu: "Mentett értékek, amelyeket egyik kulcs sem tudott megnyitni: {count}. Változatlanul maradtak.",
  tr: "İki anahtarın da açamadığı kayıtlı değerler: {count}. Olduğu gibi bırakıldılar.",
  ru: "Сохранённые значения, которые не открылись ни одним из двух ключей: {count}. Они оставлены без изменений.",
  uk: "Збережені значення, які не вдалося відкрити жодним із двох ключів: {count}. Їх залишено без змін.",
  id: "Nilai tersimpan yang tidak dapat dibuka oleh kedua kunci: {count}. Nilai tersebut dibiarkan apa adanya.",
  ar: "القيم المحفوظة التي لم يتمكن أي من المفتاحين من فتحها: {count}. تُركت كما هي.",
  fa: "مقادیر ذخیره‌شده‌ای که هیچ‌یک از دو کلید نتوانست باز کند: {count}. بدون تغییر باقی ماندند.",
  hi: "सहेजे गए मान जिन्हें दोनों में से कोई भी कुंजी नहीं खोल सकी: {count}। उन्हें जैसा था वैसा ही छोड़ दिया गया।",
  bn: "যে সংরক্ষিত মানগুলো দুটি কী-র কোনোটি খুলতে পারেনি: {count}। সেগুলো যেমন ছিল তেমনই রাখা হয়েছে।",
  ur: "محفوظ شدہ اقدار جنہیں دونوں میں سے کوئی کلید نہیں کھول سکی: {count}۔ انہیں ویسے ہی چھوڑ دیا گیا۔",
  ja: "どちらのキーでも開けなかった保存済みの値: {count}。そのまま残しています。",
  ko: "두 키 모두로 열 수 없었던 저장된 값: {count}. 그대로 두었습니다.",
  th: "ค่าที่บันทึกไว้ซึ่งกุญแจทั้งสองเปิดไม่ได้: {count} โดยยังคงไว้ตามเดิม",
  "zh-CN": "两个密钥都无法打开的已保存值：{count}。这些值保持原样。",
  "zh-TW": "兩個金鑰都無法開啟的已儲存值：{count}。這些值保持原狀。",
};

export function tSiteKeyRecovery({ locale, key }: { locale: string; key: typeof UNREADABLE_VALUES_KEY }, _optional: Record<string, never> = {}): string {
  return UNREADABLE_VALUES[locale] ?? tSecurity({ locale, key });
}
