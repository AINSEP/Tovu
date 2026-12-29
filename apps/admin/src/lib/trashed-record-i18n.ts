/**
 * @file The notice an editor shows when its open record was trashed but still holds unsaved edits.
 * Shared by the Menus and Posts dictionaries, which take it as their `productEntries` overlay.
 * It is an overlay for those Jini factories, not a dictionary a translator here indexes, so it is
 * named `_ENTRIES` like the other overlays (the same reason `UPLOAD_SIZE_PRODUCT_ENTRIES` is).
 */
const KEY = "This was moved to Trash or deleted. Your unsaved changes are still here. Restore it from Trash before saving.";

export const TRASHED_RECORD_ENTRIES: Record<string, Record<string, string>> = {
  es: { [KEY]: "Esto se movió a la Papelera o se eliminó. Tus cambios sin guardar siguen aquí. Restáuralo desde la Papelera antes de guardar." },
  de: { [KEY]: "Dies wurde in den Papierkorb verschoben oder gelöscht. Ihre nicht gespeicherten Änderungen sind noch da. Stellen Sie es vor dem Speichern aus dem Papierkorb wieder her." },
  it: { [KEY]: "Questo elemento è stato spostato nel Cestino o eliminato. Le modifiche non salvate sono ancora qui. Ripristinalo dal Cestino prima di salvare." },
  "zh-CN": { [KEY]: "此内容已移至回收站或已删除。未保存的更改仍在此处。请先从回收站恢复，再保存。" },
  "zh-TW": { [KEY]: "此內容已移至垃圾桶或已刪除。未儲存的變更仍在這裡。請先從垃圾桶還原，再儲存。" },
  ar: { [KEY]: "نُقل هذا العنصر إلى سلة المهملات أو حُذف. تغييراتك غير المحفوظة ما زالت هنا. استعِده من سلة المهملات قبل الحفظ." },
  fa: { [KEY]: "این مورد به سطل زباله منتقل یا حذف شده است. تغییرات ذخیره‌نشده شما هنوز اینجاست. پیش از ذخیره، آن را از سطل زباله بازیابی کنید." },
  ru: { [KEY]: "Этот объект перемещён в корзину или удалён. Несохранённые изменения остались здесь. Перед сохранением восстановите его из корзины." },
  ja: { [KEY]: "この項目はゴミ箱に移動されたか、削除されました。未保存の変更はここに残っています。保存する前にゴミ箱から復元してください。" },
  id: { [KEY]: "Item ini telah dipindahkan ke Sampah atau dihapus. Perubahan yang belum disimpan masih ada di sini. Pulihkan dari Sampah sebelum menyimpan." },
  "pt-BR": { [KEY]: "Este item foi movido para a Lixeira ou excluído. Suas alterações não salvas continuam aqui. Restaure-o da Lixeira antes de salvar." },
  ko: { [KEY]: "이 항목은 휴지통으로 이동되었거나 삭제되었습니다. 저장하지 않은 변경 사항은 그대로 남아 있습니다. 저장하기 전에 휴지통에서 복원하세요." },
  pl: { [KEY]: "Ten element został przeniesiony do Kosza lub usunięty. Niezapisane zmiany nadal tu są. Przed zapisaniem przywróć go z Kosza." },
  hu: { [KEY]: "Ez az elem a Kukába került vagy törölték. A nem mentett módosítások még itt vannak. Mentés előtt állítsa vissza a Kukából." },
  fr: { [KEY]: "Cet élément a été placé dans la corbeille ou supprimé. Vos modifications non enregistrées sont toujours là. Restaurez-le depuis la corbeille avant d’enregistrer." },
  uk: { [KEY]: "Цей елемент переміщено в кошик або видалено. Незбережені зміни залишилися тут. Перед збереженням відновіть його з кошика." },
  tr: { [KEY]: "Bu öğe Çöp Kutusu'na taşındı veya silindi. Kaydedilmemiş değişiklikleriniz hâlâ burada. Kaydetmeden önce Çöp Kutusu'ndan geri yükleyin." },
  th: { [KEY]: "รายการนี้ถูกย้ายไปถังขยะหรือถูกลบแล้ว การเปลี่ยนแปลงที่ยังไม่ได้บันทึกยังอยู่ที่นี่ กู้คืนจากถังขยะก่อนบันทึก" },
  hi: { [KEY]: "इसे ट्रैश में डाल दिया गया है या हटा दिया गया है। आपके बिना सहेजे बदलाव अभी यहीं हैं। सहेजने से पहले इसे ट्रैश से वापस लाएँ।" },
  ur: { [KEY]: "اسے ردی میں ڈال دیا گیا ہے یا حذف کر دیا گیا ہے۔ آپ کی غیر محفوظ تبدیلیاں ابھی یہیں ہیں۔ محفوظ کرنے سے پہلے اسے ردی سے بحال کریں۔" },
  bn: { [KEY]: "এটি ট্র্যাশে সরানো হয়েছে বা মুছে ফেলা হয়েছে। আপনার অসংরক্ষিত পরিবর্তনগুলো এখনো এখানে আছে। সংরক্ষণের আগে ট্র্যাশ থেকে এটি ফিরিয়ে আনুন।" },
};
