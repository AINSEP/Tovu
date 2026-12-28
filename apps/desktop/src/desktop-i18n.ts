import { resolveSystemLocale } from '@jini-ai/ui/core';

/** Copy for this desktop feature, in every locale supported by Tovu's admin. */
export interface DesktopCopy {
  settings: string;
  automaticUpdates: string;
  saveUpdateError: string;
  restart: string;
  restarting: string;
  siteErrors: { invalid: string; empty: string; incomplete: string; unreadable: string; add: string; start: string };
  /** The confirm before stopping a site another process serves. `{name}`/`{app}` are filled by the
   *  caller; text between backticks renders as code. */
  stopConfirm: { title: string; devBody: string; otherBody: string; confirm: string; confirming: string };
  /** The native ask before the last window closes. `{count}` is filled by the caller. */
  lastWindowQuit: { quitOne: string; quitMany: string; keepsOne: string; keepsMany: string; quit: string; keepInBackground: string; cancel: string };
  tabClose: { stopToo: string; keepRunning: string };
}
const COPY = {
  en: ['Settings', 'Automatically update Tovu', 'Could not save update preference', 'Restart', 'Restarting…'],
  es: ['Ajustes', 'Actualizar Tovu automáticamente', 'No se pudo guardar la preferencia de actualización', 'Reiniciar', 'Reiniciando…'],
  de: ['Einstellungen', 'Tovu automatisch aktualisieren', 'Update-Einstellung konnte nicht gespeichert werden', 'Neu starten', 'Neustart…'],
  it: ['Impostazioni', 'Aggiorna Tovu automaticamente', 'Impossibile salvare la preferenza di aggiornamento', 'Riavvia', 'Riavvio…'],
  'zh-CN': ['设置', '自动更新 Tovu', '无法保存更新偏好', '重启', '正在重启…'],
  'zh-TW': ['設定', '自動更新 Tovu', '無法儲存更新偏好', '重新啟動', '正在重新啟動…'],
  ar: ['الإعدادات', 'تحديث Tovu تلقائيًا', 'تعذر حفظ تفضيل التحديث', 'إعادة التشغيل', 'جارٍ إعادة التشغيل…'],
  fa: ['تنظیمات', 'به‌روزرسانی خودکار Tovu', 'ذخیرهٔ تنظیم به‌روزرسانی ممکن نشد', 'راه‌اندازی مجدد', 'در حال راه‌اندازی مجدد…'],
  ru: ['Настройки', 'Автоматически обновлять Tovu', 'Не удалось сохранить настройку обновления', 'Перезапустить', 'Перезапуск…'],
  ja: ['設定', 'Tovu を自動更新', '更新設定を保存できませんでした', '再起動', '再起動中…'],
  id: ['Pengaturan', 'Perbarui Tovu secara otomatis', 'Tidak dapat menyimpan preferensi pembaruan', 'Mulai ulang', 'Memulai ulang…'],
  'pt-BR': ['Configurações', 'Atualizar Tovu automaticamente', 'Não foi possível salvar a preferência de atualização', 'Reiniciar', 'Reiniciando…'],
  ko: ['설정', 'Tovu 자동 업데이트', '업데이트 설정을 저장할 수 없습니다', '다시 시작', '다시 시작하는 중…'],
  pl: ['Ustawienia', 'Automatycznie aktualizuj Tovu', 'Nie udało się zapisać ustawienia aktualizacji', 'Uruchom ponownie', 'Ponowne uruchamianie…'],
  hu: ['Beállítások', 'A Tovu automatikus frissítése', 'Nem sikerült menteni a frissítési beállítást', 'Újraindítás', 'Újraindítás…'],
  fr: ['Paramètres', 'Mettre à jour Tovu automatiquement', 'Impossible d’enregistrer la préférence de mise à jour', 'Redémarrer', 'Redémarrage…'],
  uk: ['Налаштування', 'Автоматично оновлювати Tovu', 'Не вдалося зберегти налаштування оновлення', 'Перезапустити', 'Перезапуск…'],
  tr: ['Ayarlar', 'Tovu’yu otomatik güncelle', 'Güncelleme tercihi kaydedilemedi', 'Yeniden başlat', 'Yeniden başlatılıyor…'],
  th: ['การตั้งค่า', 'อัปเดต Tovu โดยอัตโนมัติ', 'ไม่สามารถบันทึกการตั้งค่าการอัปเดตได้', 'เริ่มใหม่', 'กำลังเริ่มใหม่…'],
  hi: ['सेटिंग', 'Tovu को अपने आप अपडेट करें', 'अपडेट की प्राथमिकता सहेजी नहीं जा सकी', 'फिर से शुरू करें', 'फिर से शुरू हो रहा है…'],
  ur: ['ترتیبات', 'Tovu کو خودکار طور پر اپ ڈیٹ کریں', 'اپ ڈیٹ کی ترجیح محفوظ نہیں ہو سکی', 'دوبارہ شروع کریں', 'دوبارہ شروع ہو رہا ہے…'],
  bn: ['সেটিংস', 'Tovu স্বয়ংক্রিয়ভাবে আপডেট করুন', 'আপডেটের পছন্দ সংরক্ষণ করা যায়নি', 'পুনরায় চালু করুন', 'পুনরায় চালু হচ্ছে…'],
} satisfies Record<string, readonly [string, string, string, string, string]>;

type DesktopLocale = keyof typeof COPY;
const DESKTOP_LOCALES = Object.keys(COPY) as DesktopLocale[];

const SITE_ERROR_COPY: Record<string, readonly [string, string, string, string, string, string]> & { en: readonly [string, string, string, string, string, string] } = {
  en: ['This folder is not a Tovu website. Choose the folder containing your website.', 'No Tovu website was found in this folder. Choose an existing website or use Create website.', 'This Tovu website is incomplete. Choose a complete website folder.', 'Cannot read this website folder. Check that it is available and that Tovu has permission to read it.', 'Could not add this website. Check the folder and try again.', 'Could not start this website. Try again or check its logs.'],
  es: ['Esta carpeta no es un sitio web de Tovu. Elige la carpeta que contiene tu sitio web.', 'No se encontró un sitio web de Tovu en esta carpeta. Elige un sitio existente o usa Crear sitio web.', 'Este sitio web de Tovu está incompleto. Elige la carpeta de un sitio web completo.', 'No se puede leer la carpeta del sitio web. Comprueba que esté disponible y que Tovu tenga permiso para leerla.', 'No se pudo añadir este sitio web. Comprueba la carpeta e inténtalo de nuevo.', 'No se pudo iniciar este sitio web. Inténtalo de nuevo o revisa sus registros.'],
  de: ['Dieser Ordner ist keine Tovu-Website. Wähle den Ordner mit deiner Website.', 'In diesem Ordner wurde keine Tovu-Website gefunden. Wähle eine bestehende Website oder verwende Website erstellen.', 'Diese Tovu-Website ist unvollständig. Wähle einen vollständigen Website-Ordner.', 'Der Website-Ordner kann nicht gelesen werden. Prüfe, ob er verfügbar ist und Tovu Leserechte hat.', 'Diese Website konnte nicht hinzugefügt werden. Prüfe den Ordner und versuche es erneut.', 'Diese Website konnte nicht gestartet werden. Versuche es erneut oder prüfe die Protokolle.'],
  it: ['Questa cartella non è un sito web Tovu. Scegli la cartella che contiene il tuo sito web.', 'Nessun sito web Tovu trovato in questa cartella. Scegli un sito esistente o usa Crea sito web.', 'Questo sito web Tovu è incompleto. Scegli la cartella di un sito web completo.', 'Impossibile leggere la cartella del sito web. Verifica che sia disponibile e che Tovu abbia il permesso di leggerla.', 'Impossibile aggiungere questo sito web. Controlla la cartella e riprova.', 'Impossibile avviare questo sito web. Riprova o controlla i registri.'],
  'zh-CN': ['此文件夹不是 Tovu 网站。请选择包含网站的文件夹。', '此文件夹中未找到 Tovu 网站。请选择现有网站或使用“创建网站”。', '此 Tovu 网站不完整。请选择完整的网站文件夹。', '无法读取此网站文件夹。请检查文件夹是否可用，以及 Tovu 是否有读取权限。', '无法添加此网站。请检查文件夹后重试。', '无法启动此网站。请重试或查看日志。'],
  'zh-TW': ['此資料夾不是 Tovu 網站。請選擇包含網站的資料夾。', '此資料夾中找不到 Tovu 網站。請選擇現有網站或使用「建立網站」。', '此 Tovu 網站不完整。請選擇完整的網站資料夾。', '無法讀取此網站資料夾。請確認資料夾可用，且 Tovu 有讀取權限。', '無法新增此網站。請檢查資料夾後重試。', '無法啟動此網站。請重試或查看記錄。'],
  ar: ['هذا المجلد ليس موقع Tovu. اختر المجلد الذي يحتوي على موقعك.', 'لم يُعثر على موقع Tovu في هذا المجلد. اختر موقعًا موجودًا أو استخدم إنشاء موقع.', 'موقع Tovu هذا غير مكتمل. اختر مجلد موقع مكتمل.', 'تعذرت قراءة مجلد الموقع. تأكد من توفره ومن امتلاك Tovu إذن قراءته.', 'تعذرت إضافة هذا الموقع. تحقق من المجلد وحاول مجددًا.', 'تعذر تشغيل هذا الموقع. حاول مجددًا أو تحقق من سجلاته.'],
  fa: ['این پوشه یک وب‌سایت Tovu نیست. پوشهٔ حاوی وب‌سایت خود را انتخاب کنید.', 'هیچ وب‌سایت Tovu در این پوشه پیدا نشد. یک وب‌سایت موجود انتخاب کنید یا از ایجاد وب‌سایت استفاده کنید.', 'این وب‌سایت Tovu ناقص است. پوشهٔ یک وب‌سایت کامل را انتخاب کنید.', 'خواندن پوشهٔ وب‌سایت ممکن نیست. در دسترس بودن آن و مجوز خواندن Tovu را بررسی کنید.', 'افزودن این وب‌سایت ممکن نشد. پوشه را بررسی و دوباره تلاش کنید.', 'راه‌اندازی این وب‌سایت ممکن نشد. دوباره تلاش کنید یا گزارش‌های آن را بررسی کنید.'],
  ru: ['Эта папка не является сайтом Tovu. Выберите папку, содержащую ваш сайт.', 'В этой папке не найден сайт Tovu. Выберите существующий сайт или используйте Создать сайт.', 'Этот сайт Tovu неполный. Выберите папку полного сайта.', 'Не удалось прочитать папку сайта. Проверьте её доступность и разрешение Tovu на чтение.', 'Не удалось добавить этот сайт. Проверьте папку и повторите попытку.', 'Не удалось запустить этот сайт. Повторите попытку или проверьте журналы.'],
  ja: ['このフォルダーは Tovu のウェブサイトではありません。ウェブサイトを含むフォルダーを選択してください。', 'このフォルダーに Tovu のウェブサイトが見つかりません。既存のサイトを選択するか、ウェブサイトを作成を使用してください。', 'この Tovu ウェブサイトは不完全です。完全なウェブサイトのフォルダーを選択してください。', 'ウェブサイトのフォルダーを読み取れません。利用可能かどうかと Tovu の読み取り権限を確認してください。', 'このウェブサイトを追加できませんでした。フォルダーを確認して再試行してください。', 'このウェブサイトを起動できませんでした。再試行するか、ログを確認してください。'],
  id: ['Folder ini bukan situs web Tovu. Pilih folder yang berisi situs web Anda.', 'Tidak ada situs web Tovu dalam folder ini. Pilih situs yang sudah ada atau gunakan Buat situs web.', 'Situs web Tovu ini tidak lengkap. Pilih folder situs web yang lengkap.', 'Folder situs web tidak dapat dibaca. Pastikan tersedia dan Tovu memiliki izin untuk membacanya.', 'Situs web ini tidak dapat ditambahkan. Periksa folder dan coba lagi.', 'Situs web ini tidak dapat dimulai. Coba lagi atau periksa lognya.'],
  'pt-BR': ['Esta pasta não é um site Tovu. Escolha a pasta que contém seu site.', 'Nenhum site Tovu foi encontrado nesta pasta. Escolha um site existente ou use Criar site.', 'Este site Tovu está incompleto. Escolha a pasta de um site completo.', 'Não é possível ler a pasta do site. Verifique se está disponível e se o Tovu tem permissão de leitura.', 'Não foi possível adicionar este site. Verifique a pasta e tente novamente.', 'Não foi possível iniciar este site. Tente novamente ou verifique os registros.'],
  ko: ['이 폴더는 Tovu 웹사이트가 아닙니다. 웹사이트가 들어 있는 폴더를 선택하세요.', '이 폴더에서 Tovu 웹사이트를 찾지 못했습니다. 기존 웹사이트를 선택하거나 웹사이트 만들기를 사용하세요.', '이 Tovu 웹사이트는 불완전합니다. 완전한 웹사이트 폴더를 선택하세요.', '웹사이트 폴더를 읽을 수 없습니다. 폴더를 사용할 수 있는지와 Tovu의 읽기 권한을 확인하세요.', '이 웹사이트를 추가하지 못했습니다. 폴더를 확인하고 다시 시도하세요.', '이 웹사이트를 시작하지 못했습니다. 다시 시도하거나 로그를 확인하세요.'],
  pl: ['Ten folder nie jest witryną Tovu. Wybierz folder zawierający Twoją witrynę.', 'W tym folderze nie znaleziono witryny Tovu. Wybierz istniejącą witrynę lub użyj Utwórz witrynę.', 'Ta witryna Tovu jest niekompletna. Wybierz folder kompletnej witryny.', 'Nie można odczytać folderu witryny. Sprawdź jego dostępność i uprawnienia Tovu do odczytu.', 'Nie udało się dodać tej witryny. Sprawdź folder i spróbuj ponownie.', 'Nie udało się uruchomić tej witryny. Spróbuj ponownie lub sprawdź dzienniki.'],
  hu: ['Ez a mappa nem Tovu-webhely. Válaszd a webhelyet tartalmazó mappát.', 'Ebben a mappában nem található Tovu-webhely. Válassz meglévő webhelyet, vagy használd a Webhely létrehozása lehetőséget.', 'Ez a Tovu-webhely hiányos. Válassz teljes webhelymappát.', 'A webhely mappája nem olvasható. Ellenőrizd az elérhetőségét és a Tovu olvasási jogosultságát.', 'A webhelyet nem sikerült hozzáadni. Ellenőrizd a mappát, és próbáld újra.', 'A webhelyet nem sikerült elindítani. Próbáld újra, vagy ellenőrizd a naplókat.'],
  fr: ['Ce dossier n’est pas un site Tovu. Choisissez le dossier contenant votre site.', 'Aucun site Tovu n’a été trouvé dans ce dossier. Choisissez un site existant ou utilisez Créer un site.', 'Ce site Tovu est incomplet. Choisissez le dossier d’un site complet.', 'Impossible de lire le dossier du site. Vérifiez sa disponibilité et les autorisations de lecture de Tovu.', 'Impossible d’ajouter ce site. Vérifiez le dossier et réessayez.', 'Impossible de démarrer ce site. Réessayez ou consultez ses journaux.'],
  uk: ['Ця папка не є сайтом Tovu. Виберіть папку, що містить ваш сайт.', 'У цій папці не знайдено сайт Tovu. Виберіть наявний сайт або скористайтеся Створити сайт.', 'Цей сайт Tovu неповний. Виберіть папку повного сайту.', 'Не вдалося прочитати папку сайту. Перевірте її доступність і дозвіл Tovu на читання.', 'Не вдалося додати цей сайт. Перевірте папку та спробуйте ще раз.', 'Не вдалося запустити цей сайт. Спробуйте ще раз або перевірте журнали.'],
  tr: ['Bu klasör bir Tovu web sitesi değil. Web sitenizi içeren klasörü seçin.', 'Bu klasörde Tovu web sitesi bulunamadı. Mevcut bir site seçin veya Web sitesi oluştur seçeneğini kullanın.', 'Bu Tovu web sitesi eksik. Tam bir web sitesi klasörü seçin.', 'Web sitesi klasörü okunamıyor. Kullanılabilir olduğunu ve Tovu’nun okuma izni bulunduğunu kontrol edin.', 'Bu web sitesi eklenemedi. Klasörü kontrol edip tekrar deneyin.', 'Bu web sitesi başlatılamadı. Tekrar deneyin veya günlüklerini kontrol edin.'],
  th: ['โฟลเดอร์นี้ไม่ใช่เว็บไซต์ Tovu เลือกโฟลเดอร์ที่มีเว็บไซต์ของคุณ', 'ไม่พบเว็บไซต์ Tovu ในโฟลเดอร์นี้ เลือกเว็บไซต์ที่มีอยู่หรือใช้สร้างเว็บไซต์', 'เว็บไซต์ Tovu นี้ไม่สมบูรณ์ เลือกโฟลเดอร์เว็บไซต์ที่สมบูรณ์', 'ไม่สามารถอ่านโฟลเดอร์เว็บไซต์ได้ ตรวจสอบว่าโฟลเดอร์พร้อมใช้งานและ Tovu มีสิทธิ์อ่าน', 'ไม่สามารถเพิ่มเว็บไซต์นี้ได้ ตรวจสอบโฟลเดอร์แล้วลองอีกครั้ง', 'ไม่สามารถเริ่มเว็บไซต์นี้ได้ ลองอีกครั้งหรือตรวจสอบบันทึก'],
  hi: ['यह फ़ोल्डर Tovu वेबसाइट नहीं है। अपनी वेबसाइट वाला फ़ोल्डर चुनें।', 'इस फ़ोल्डर में कोई Tovu वेबसाइट नहीं मिली। मौजूदा वेबसाइट चुनें या वेबसाइट बनाएँ का उपयोग करें।', 'यह Tovu वेबसाइट अधूरी है। पूरी वेबसाइट का फ़ोल्डर चुनें।', 'वेबसाइट का फ़ोल्डर पढ़ा नहीं जा सकता। जाँचें कि वह उपलब्ध है और Tovu को पढ़ने की अनुमति है।', 'यह वेबसाइट जोड़ी नहीं जा सकी। फ़ोल्डर जाँचें और फिर कोशिश करें।', 'यह वेबसाइट शुरू नहीं हो सकी। फिर कोशिश करें या उसके लॉग जाँचें।'],
  ur: ['یہ فولڈر Tovu ویب سائٹ نہیں ہے۔ اپنی ویب سائٹ والا فولڈر منتخب کریں۔', 'اس فولڈر میں کوئی Tovu ویب سائٹ نہیں ملی۔ موجودہ ویب سائٹ منتخب کریں یا ویب سائٹ بنائیں استعمال کریں۔', 'یہ Tovu ویب سائٹ نامکمل ہے۔ مکمل ویب سائٹ کا فولڈر منتخب کریں۔', 'ویب سائٹ کا فولڈر پڑھا نہیں جا سکتا۔ اس کی دستیابی اور Tovu کی پڑھنے کی اجازت جانچیں۔', 'یہ ویب سائٹ شامل نہیں ہو سکی۔ فولڈر جانچیں اور دوبارہ کوشش کریں۔', 'یہ ویب سائٹ شروع نہیں ہو سکی۔ دوبارہ کوشش کریں یا اس کے لاگ جانچیں۔'],
  bn: ['এই ফোল্ডারটি Tovu ওয়েবসাইট নয়। আপনার ওয়েবসাইট থাকা ফোল্ডারটি বেছে নিন।', 'এই ফোল্ডারে কোনো Tovu ওয়েবসাইট পাওয়া যায়নি। বিদ্যমান ওয়েবসাইট বেছে নিন বা ওয়েবসাইট তৈরি করুন ব্যবহার করুন।', 'এই Tovu ওয়েবসাইটটি অসম্পূর্ণ। সম্পূর্ণ ওয়েবসাইটের ফোল্ডার বেছে নিন।', 'ওয়েবসাইটের ফোল্ডার পড়া যাচ্ছে না। এটি উপলব্ধ আছে এবং Tovu-এর পড়ার অনুমতি আছে কিনা দেখুন।', 'এই ওয়েবসাইট যোগ করা যায়নি। ফোল্ডার পরীক্ষা করে আবার চেষ্টা করুন।', 'এই ওয়েবসাইট চালু করা যায়নি। আবার চেষ্টা করুন বা এর লগ পরীক্ষা করুন।'],
};

/** [title, devBody, otherBody, confirm, confirming] — owner 2026-10-13 wrote the English dev body. */
const STOP_CONFIRM_COPY: Record<string, readonly [string, string, string, string, string]> & { en: readonly [string, string, string, string, string] } = {
  en: ['Stop {name}?', 'This stops `npm run dev`, including the admin dev server.', 'This stops the server running this site in {app}.', 'Stop', 'Stopping…'],
  es: ['¿Detener {name}?', 'Esto detiene `npm run dev`, incluido el servidor de desarrollo del panel de administración.', 'Esto detiene el servidor que ejecuta este sitio en {app}.', 'Detener', 'Deteniendo…'],
  de: ['{name} stoppen?', 'Dadurch wird `npm run dev` beendet, einschließlich des Admin-Entwicklungsservers.', 'Dadurch wird der Server beendet, der diese Website in {app} ausführt.', 'Stoppen', 'Wird gestoppt…'],
  it: ['Arrestare {name}?', 'Questo arresta `npm run dev`, incluso il server di sviluppo dell’amministrazione.', 'Questo arresta il server che esegue questo sito in {app}.', 'Arresta', 'Arresto…'],
  'zh-CN': ['停止 {name}？', '这将停止 `npm run dev`，包括管理后台开发服务器。', '这将停止在 {app} 中运行此网站的服务器。', '停止', '正在停止…'],
  'zh-TW': ['停止 {name}？', '這會停止 `npm run dev`，包括管理後台開發伺服器。', '這會停止在 {app} 中執行此網站的伺服器。', '停止', '正在停止…'],
  ar: ['إيقاف {name}؟', 'سيؤدي هذا إلى إيقاف `npm run dev`، بما في ذلك خادم تطوير لوحة الإدارة.', 'سيؤدي هذا إلى إيقاف الخادم الذي يشغّل هذا الموقع في {app}.', 'إيقاف', 'جارٍ الإيقاف…'],
  fa: ['{name} متوقف شود؟', 'این کار `npm run dev` را متوقف می‌کند، از جمله سرور توسعهٔ پنل مدیریت.', 'این کار سروری را که این سایت را در {app} اجرا می‌کند متوقف می‌کند.', 'توقف', 'در حال توقف…'],
  ru: ['Остановить {name}?', 'Это остановит `npm run dev`, включая сервер разработки админ-панели.', 'Это остановит сервер, на котором этот сайт работает в {app}.', 'Остановить', 'Остановка…'],
  ja: ['{name} を停止しますか？', '`npm run dev` を停止します。管理画面の開発サーバーも停止します。', '{app} でこのサイトを実行しているサーバーを停止します。', '停止', '停止中…'],
  id: ['Hentikan {name}?', 'Ini menghentikan `npm run dev`, termasuk server pengembangan admin.', 'Ini menghentikan server yang menjalankan situs ini di {app}.', 'Hentikan', 'Menghentikan…'],
  'pt-BR': ['Parar {name}?', 'Isso para o `npm run dev`, incluindo o servidor de desenvolvimento do admin.', 'Isso para o servidor que executa este site no {app}.', 'Parar', 'Parando…'],
  ko: ['{name}을(를) 중지할까요?', '`npm run dev`를 중지합니다. 관리자 개발 서버도 함께 중지됩니다.', '{app}에서 이 사이트를 실행 중인 서버를 중지합니다.', '중지', '중지하는 중…'],
  pl: ['Zatrzymać {name}?', 'To zatrzyma `npm run dev`, w tym serwer deweloperski panelu administracyjnego.', 'To zatrzyma serwer, który uruchamia tę witrynę w {app}.', 'Zatrzymaj', 'Zatrzymywanie…'],
  hu: ['Leállítod: {name}?', 'Ez leállítja az `npm run dev` folyamatot, az admin fejlesztői szerverével együtt.', 'Ez leállítja a szervert, amely ezt a webhelyet a(z) {app} alkalmazásban futtatja.', 'Leállítás', 'Leállítás folyamatban…'],
  fr: ['Arrêter {name} ?', 'Cela arrête `npm run dev`, y compris le serveur de développement de l’administration.', 'Cela arrête le serveur qui exécute ce site dans {app}.', 'Arrêter', 'Arrêt…'],
  uk: ['Зупинити {name}?', 'Це зупинить `npm run dev`, разом із сервером розробки адмін-панелі.', 'Це зупинить сервер, на якому цей сайт працює в {app}.', 'Зупинити', 'Зупинення…'],
  tr: ['{name} durdurulsun mu?', 'Bu işlem, yönetici geliştirme sunucusu dahil `npm run dev` sürecini durdurur.', 'Bu işlem, bu siteyi {app} içinde çalıştıran sunucuyu durdurur.', 'Durdur', 'Durduruluyor…'],
  th: ['หยุด {name} ไหม', 'การดำเนินการนี้จะหยุด `npm run dev` รวมถึงเซิร์ฟเวอร์พัฒนาของผู้ดูแลระบบ', 'การดำเนินการนี้จะหยุดเซิร์ฟเวอร์ที่รันเว็บไซต์นี้ใน {app}', 'หยุด', 'กำลังหยุด…'],
  hi: ['{name} रोकें?', 'इससे `npm run dev` रुक जाएगा, जिसमें एडमिन डेवलपमेंट सर्वर भी शामिल है।', 'इससे वह सर्वर रुक जाएगा जो इस साइट को {app} में चला रहा है।', 'रोकें', 'रोका जा रहा है…'],
  ur: ['{name} روکیں؟', 'اس سے `npm run dev` رک جائے گا، بشمول ایڈمن ڈیولپمنٹ سرور۔', 'اس سے وہ سرور رک جائے گا جو اس سائٹ کو {app} میں چلا رہا ہے۔', 'روکیں', 'روکا جا رہا ہے…'],
  bn: ['{name} বন্ধ করবেন?', 'এটি `npm run dev` বন্ধ করবে, অ্যাডমিন ডেভেলপমেন্ট সার্ভারসহ।', 'এটি {app}-এ এই সাইট চালানো সার্ভারটি বন্ধ করবে।', 'বন্ধ করুন', 'বন্ধ হচ্ছে…'],
};

/** [stopToo, keepRunning, keepInBackground]: the tab close ask and the last-window box's third answer. */
const KEEP_RUNNING_COPY: Record<string, readonly [string, string, string]> & { en: readonly [string, string, string] } = {
  en: ['Stop {name} too?', 'Keep running', 'Keep running in background'],
  es: ['¿Detener también {name}?', 'Seguir en ejecución', 'Seguir en segundo plano'],
  de: ['{name} auch stoppen?', 'Weiterlaufen lassen', 'Im Hintergrund weiterlaufen lassen'],
  it: ['Arrestare anche {name}?', 'Lascia in esecuzione', 'Lascia in esecuzione in background'],
  'zh-CN': ['同时停止 {name}？', '继续运行', '在后台继续运行'],
  'zh-TW': ['同時停止 {name}？', '繼續執行', '在背景繼續執行'],
  ar: ['هل تريد إيقاف {name} أيضًا؟', 'متابعة التشغيل', 'متابعة التشغيل في الخلفية'],
  fa: ['{name} هم متوقف شود؟', 'ادامهٔ اجرا', 'ادامهٔ اجرا در پس‌زمینه'],
  ru: ['Остановить и {name}?', 'Оставить работать', 'Оставить работать в фоне'],
  ja: ['{name} も停止しますか？', '実行したままにする', 'バックグラウンドで実行を続ける'],
  id: ['Hentikan {name} juga?', 'Biarkan berjalan', 'Biarkan berjalan di latar belakang'],
  'pt-BR': ['Parar {name} também?', 'Manter em execução', 'Manter em execução em segundo plano'],
  ko: ['{name}도 중지할까요?', '계속 실행', '백그라운드에서 계속 실행'],
  pl: ['Zatrzymać też {name}?', 'Pozostaw uruchomioną', 'Pozostaw działającą w tle'],
  hu: ['Leállítod ezt is: {name}?', 'Fusson tovább', 'Fusson tovább a háttérben'],
  fr: ['Arrêter aussi {name} ?', 'Laisser en cours', 'Laisser en cours en arrière-plan'],
  uk: ['Також зупинити {name}?', 'Залишити запущеним', 'Залишити працювати у фоні'],
  tr: ['{name} da durdurulsun mu?', 'Çalışmaya devam etsin', 'Arka planda çalışmaya devam etsin'],
  th: ['หยุด {name} ด้วยไหม', 'ให้ทำงานต่อ', 'ให้ทำงานต่อในเบื้องหลัง'],
  hi: ['{name} को भी रोकें?', 'चलने दें', 'बैकग्राउंड में चलने दें'],
  ur: ['{name} کو بھی روکیں؟', 'چلنے دیں', 'پس منظر میں چلنے دیں'],
  bn: ['{name}-ও বন্ধ করবেন?', 'চালু রাখুন', 'ব্যাকগ্রাউন্ডে চালু রাখুন'],
};

/** [quitOne, quitMany, keepsOne, keepsMany, quit, cancel] — owner 2026-11-05 wrote the English question.
 *  `quitMany`/`keepsMany` fill any count above 1, so languages whose noun form changes with the
 *  number (ar, pl, ru, uk) put the count in brackets instead of beside the noun. */
const LAST_WINDOW_QUIT_COPY: Record<string, readonly [string, string, string, string, string, string]> & { en: readonly [string, string, string, string, string, string] } = {
  en: ['Quit Tovu and stop 1 running site?', 'Quit Tovu and stop {count} running sites?', '1 site this app didn’t start keeps running.', '{count} sites this app didn’t start keep running.', 'Quit', 'Cancel'],
  es: ['¿Salir de Tovu y detener 1 sitio en ejecución?', '¿Salir de Tovu y detener {count} sitios en ejecución?', '1 sitio que esta app no inició sigue en ejecución.', '{count} sitios que esta app no inició siguen en ejecución.', 'Salir', 'Cancelar'],
  de: ['Tovu beenden und 1 laufende Website stoppen?', 'Tovu beenden und {count} laufende Websites stoppen?', '1 Website, die diese App nicht gestartet hat, läuft weiter.', '{count} Websites, die diese App nicht gestartet hat, laufen weiter.', 'Beenden', 'Abbrechen'],
  it: ['Uscire da Tovu e arrestare 1 sito in esecuzione?', 'Uscire da Tovu e arrestare {count} siti in esecuzione?', '1 sito non avviato da questa app resta in esecuzione.', '{count} siti non avviati da questa app restano in esecuzione.', 'Esci', 'Annulla'],
  'zh-CN': ['退出 Tovu 并停止 1 个正在运行的网站？', '退出 Tovu 并停止 {count} 个正在运行的网站？', '1 个不是由此应用启动的网站会继续运行。', '{count} 个不是由此应用启动的网站会继续运行。', '退出', '取消'],
  'zh-TW': ['結束 Tovu 並停止 1 個執行中的網站？', '結束 Tovu 並停止 {count} 個執行中的網站？', '1 個不是由此應用程式啟動的網站會繼續執行。', '{count} 個不是由此應用程式啟動的網站會繼續執行。', '結束', '取消'],
  ar: ['إنهاء Tovu وإيقاف موقع واحد قيد التشغيل؟', 'إنهاء Tovu وإيقاف المواقع قيد التشغيل ({count})؟', 'سيبقى موقع واحد لم يشغّله هذا التطبيق قيد التشغيل.', 'ستبقى المواقع التي لم يشغّلها هذا التطبيق قيد التشغيل ({count}).', 'إنهاء', 'إلغاء'],
  fa: ['خروج از Tovu و توقف 1 سایت در حال اجرا؟', 'خروج از Tovu و توقف {count} سایت در حال اجرا؟', '1 سایت که این برنامه آن را راه‌اندازی نکرده در حال اجرا می‌ماند.', '{count} سایت که این برنامه آن‌ها را راه‌اندازی نکرده در حال اجرا می‌مانند.', 'خروج', 'لغو'],
  ru: ['Выйти из Tovu и остановить 1 работающий сайт?', 'Выйти из Tovu и остановить работающие сайты ({count})?', '1 сайт, запущенный не этим приложением, продолжит работать.', 'Сайты, запущенные не этим приложением, продолжат работать ({count}).', 'Выйти', 'Отмена'],
  ja: ['Tovu を終了して、実行中のサイト 1 件を停止しますか？', 'Tovu を終了して、実行中のサイト {count} 件を停止しますか？', 'このアプリが起動していないサイト 1 件は実行を続けます。', 'このアプリが起動していないサイト {count} 件は実行を続けます。', '終了', 'キャンセル'],
  id: ['Keluar dari Tovu dan hentikan 1 situs yang berjalan?', 'Keluar dari Tovu dan hentikan {count} situs yang berjalan?', '1 situs yang tidak dimulai oleh aplikasi ini tetap berjalan.', '{count} situs yang tidak dimulai oleh aplikasi ini tetap berjalan.', 'Keluar', 'Batal'],
  'pt-BR': ['Sair do Tovu e parar 1 site em execução?', 'Sair do Tovu e parar {count} sites em execução?', '1 site que este app não iniciou continua em execução.', '{count} sites que este app não iniciou continuam em execução.', 'Sair', 'Cancelar'],
  ko: ['Tovu를 종료하고 실행 중인 사이트 1개를 중지할까요?', 'Tovu를 종료하고 실행 중인 사이트 {count}개를 중지할까요?', '이 앱이 시작하지 않은 사이트 1개는 계속 실행됩니다.', '이 앱이 시작하지 않은 사이트 {count}개는 계속 실행됩니다.', '종료', '취소'],
  pl: ['Zamknąć Tovu i zatrzymać 1 działającą witrynę?', 'Zamknąć Tovu i zatrzymać działające witryny ({count})?', '1 witryna, której ta aplikacja nie uruchomiła, będzie nadal działać.', 'Witryny, których ta aplikacja nie uruchomiła, będą nadal działać ({count}).', 'Zakończ', 'Anuluj'],
  hu: ['Kilépsz a Tovuból, és leállítasz 1 futó webhelyet?', 'Kilépsz a Tovuból, és leállítasz {count} futó webhelyet?', '1 webhely, amelyet nem ez az alkalmazás indított, tovább fut.', '{count} webhely, amelyet nem ez az alkalmazás indított, tovább fut.', 'Kilépés', 'Mégse'],
  fr: ['Quitter Tovu et arrêter 1 site en cours d’exécution ?', 'Quitter Tovu et arrêter {count} sites en cours d’exécution ?', '1 site que cette app n’a pas démarré continue de fonctionner.', '{count} sites que cette app n’a pas démarrés continuent de fonctionner.', 'Quitter', 'Annuler'],
  uk: ['Вийти з Tovu та зупинити 1 запущений сайт?', 'Вийти з Tovu та зупинити запущені сайти ({count})?', '1 сайт, запущений не цим застосунком, працюватиме далі.', 'Сайти, запущені не цим застосунком, працюватимуть далі ({count}).', 'Вийти', 'Скасувати'],
  tr: ['Tovu’dan çıkılsın ve çalışan 1 site durdurulsun mu?', 'Tovu’dan çıkılsın ve çalışan {count} site durdurulsun mu?', 'Bu uygulamanın başlatmadığı 1 site çalışmaya devam eder.', 'Bu uygulamanın başlatmadığı {count} site çalışmaya devam eder.', 'Çık', 'İptal'],
  th: ['ออกจาก Tovu และหยุดเว็บไซต์ที่กำลังทำงาน 1 แห่งไหม', 'ออกจาก Tovu และหยุดเว็บไซต์ที่กำลังทำงาน {count} แห่งไหม', 'เว็บไซต์ 1 แห่งที่แอปนี้ไม่ได้เริ่มจะยังคงทำงานต่อ', 'เว็บไซต์ {count} แห่งที่แอปนี้ไม่ได้เริ่มจะยังคงทำงานต่อ', 'ออก', 'ยกเลิก'],
  hi: ['Tovu बंद करें और चल रही 1 साइट रोकें?', 'Tovu बंद करें और चल रही {count} साइटें रोकें?', '1 साइट जिसे इस ऐप ने शुरू नहीं किया, चलती रहेगी।', '{count} साइटें जिन्हें इस ऐप ने शुरू नहीं किया, चलती रहेंगी।', 'बंद करें', 'रद्द करें'],
  ur: ['Tovu بند کریں اور چلتی ہوئی 1 سائٹ روکیں؟', 'Tovu بند کریں اور چلتی ہوئی {count} سائٹس روکیں؟', '1 سائٹ جو اس ایپ نے شروع نہیں کی، چلتی رہے گی۔', '{count} سائٹس جو اس ایپ نے شروع نہیں کیں، چلتی رہیں گی۔', 'بند کریں', 'منسوخ کریں'],
  bn: ['Tovu থেকে প্রস্থান করে চলমান 1টি সাইট বন্ধ করবেন?', 'Tovu থেকে প্রস্থান করে চলমান {count}টি সাইট বন্ধ করবেন?', 'এই অ্যাপ চালু করেনি এমন 1টি সাইট চলতে থাকবে।', 'এই অ্যাপ চালু করেনি এমন {count}টি সাইট চলতে থাকবে।', 'প্রস্থান', 'বাতিল'],
};

/**
 * The locale the renderer runs in: the browser's `navigator.language`, or `en` where there is no
 * navigator at all (a non-browser host). Pure given its port; no errors.
 * @complexity O(1).
 */
export function runtimeLocale(
  _input: Record<string, never> = {},
  { navigator: nav = globalThis.navigator }: { navigator?: Pick<Navigator, 'language'> | null } = {},
): string {
  return nav == null ? 'en' : nav.language;
}

/** Exact (case-insensitive, `_` or `-`) row first, then the Chinese script/region mapping; any other
 *  tag goes through the shared resolver, whose base-language match sends a region with no row of its own
 *  to that language's row (`pt-PT` -> `pt-BR`) instead of a bare `pt` key that has none. */
// Preserve regional matching and Chinese-script fallback for this desktop's copy tables.
function desktopLocaleKey({ locale }: { locale: string }): DesktopLocale {
  const normalized = locale.replace(/_/g, '-');
  const exact = DESKTOP_LOCALES.find(key => key.toLowerCase() === normalized.toLowerCase());
  if (exact !== undefined) return exact;
  if (normalized.toLowerCase().startsWith('zh')) return /tw|hk|hant/i.test(normalized) ? 'zh-TW' : 'zh-CN';
  const resolved = resolveSystemLocale({ languages: [normalized], supportedLocales: DESKTOP_LOCALES }, {});
  return (resolved as DesktopLocale | null) ?? 'en';
}

export function desktopCopy({ locale }: { locale: string }, _optionalArgs = {}): DesktopCopy {
  const key = desktopLocaleKey({ locale });
  const row = COPY[key];
  const [settings, automaticUpdates, saveUpdateError, restart, restarting] = row;
  const [invalid, empty, incomplete, unreadable, add, start] = SITE_ERROR_COPY[key] ?? SITE_ERROR_COPY.en;
  const [title, devBody, otherBody, confirm, confirming] = STOP_CONFIRM_COPY[key] ?? STOP_CONFIRM_COPY.en;
  const [quitOne, quitMany, keepsOne, keepsMany, quit, cancel] = LAST_WINDOW_QUIT_COPY[key] ?? LAST_WINDOW_QUIT_COPY.en;
  const [stopToo, keepRunning, keepInBackground] = KEEP_RUNNING_COPY[key] ?? KEEP_RUNNING_COPY.en;
  return { settings, automaticUpdates, saveUpdateError, restart, restarting, siteErrors: { invalid, empty, incomplete, unreadable, add, start },
    stopConfirm: { title, devBody, otherBody, confirm, confirming },
    lastWindowQuit: { quitOne, quitMany, keepsOne, keepsMany, quit, keepInBackground, cancel },
    tabClose: { stopToo, keepRunning } };
}

const LOCAL_PREFERENCES_COPY: Record<DesktopLocale, readonly [string, string, string, string]> = {
  en: ["Desktop automation (next launch)", "Keep local failure records (next launch)", "Could not save desktop setting", "Try changing the setting again after checking that Tovu can write its preferences."],
  es: ["Automatización del escritorio (próximo inicio)", "Guardar errores localmente (próximo inicio)", "No se pudo guardar el ajuste", "Comprueba que Tovu pueda guardar sus preferencias y vuelve a intentarlo."],
  de: ["Desktop-Automatisierung (ab dem nächsten Start)", "Fehlerprotokolle lokal speichern (ab dem nächsten Start)", "Desktop-Einstellung konnte nicht gespeichert werden", "Prüfe, ob Tovu seine Einstellungen speichern kann, und versuche dann erneut, die Einstellung zu ändern."],
  it: ["Automazione del desktop (dal prossimo avvio)", "Conserva i registri degli errori in locale (dal prossimo avvio)", "Impossibile salvare l’impostazione del desktop", "Verifica che Tovu possa salvare le sue preferenze, poi riprova a modificare l’impostazione."],
  "zh-CN": ["桌面自动化（下次启动生效）", "保留本地故障记录（下次启动生效）", "无法保存桌面设置", "请确认 Tovu 能够写入偏好设置，然后重试。"],
  "zh-TW": ["桌面自動化（下次啟動生效）", "保留本機錯誤記錄（下次啟動生效）", "無法儲存桌面設定", "請確認 Tovu 可以寫入偏好設定，再試著變更設定。"],
  ar: ["أتمتة سطح المكتب (عند التشغيل التالي)", "الاحتفاظ بسجلات الأعطال محليًا (عند التشغيل التالي)", "تعذّر حفظ إعداد سطح المكتب", "تحقّق من إمكانية حفظ Tovu لتفضيلاته، ثم حاول تغيير الإعداد مرة أخرى."],
  fa: ["خودکارسازی دسکتاپ (از اجرای بعدی)", "نگهداری گزارش‌های خطا به‌صورت محلی (از اجرای بعدی)", "ذخیرهٔ تنظیم دسکتاپ ممکن نشد", "مطمئن شوید Tovu می‌تواند تنظیمات خود را ذخیره کند، سپس دوباره برای تغییر این گزینه تلاش کنید."],
  ru: ["Автоматизация рабочего стола (со следующего запуска)", "Хранить журналы ошибок локально (со следующего запуска)", "Не удалось сохранить настройку настольного приложения", "Проверьте, может ли Tovu сохранять настройки, и попробуйте изменить эту настройку ещё раз."],
  ja: ["デスクトップの自動操作（次回起動時から）", "エラー記録をローカルに保存（次回起動時から）", "デスクトップ設定を保存できませんでした", "Tovu が設定を書き込めることを確認してから、もう一度設定を変更してください。"],
  id: ["Otomatisasi desktop (mulai saat aplikasi dibuka lagi)", "Simpan catatan kegagalan secara lokal (mulai saat aplikasi dibuka lagi)", "Pengaturan desktop tidak dapat disimpan", "Pastikan Tovu dapat menyimpan preferensinya, lalu coba ubah pengaturannya lagi."],
  "pt-BR": ["Automação do desktop (a partir da próxima inicialização)", "Manter registros de falhas localmente (a partir da próxima inicialização)", "Não foi possível salvar a configuração do desktop", "Verifique se o Tovu pode salvar suas preferências e tente alterar a configuração novamente."],
  ko: ["데스크톱 자동화 (다음 실행부터 적용)", "오류 기록을 로컬에 보관 (다음 실행부터 적용)", "데스크톱 설정을 저장할 수 없습니다", "Tovu가 환경설정을 저장할 수 있는지 확인한 후 설정을 다시 변경해 보세요."],
  pl: ["Automatyzacja aplikacji desktopowej (od następnego uruchomienia)", "Zapisuj dzienniki błędów lokalnie (od następnego uruchomienia)", "Nie udało się zapisać ustawienia aplikacji desktopowej", "Sprawdź, czy Tovu może zapisywać swoje preferencje, a następnie spróbuj ponownie zmienić ustawienie."],
  hu: ["Asztali automatizálás (a következő indítástól)", "Hibanaplók helyi mentése (a következő indítástól)", "Az asztali beállítást nem sikerült menteni", "Ellenőrizd, hogy a Tovu tudja-e menteni a beállításait, majd próbáld újra módosítani ezt a beállítást."],
  fr: ["Automatisation du bureau (prochain lancement)", "Conserver les erreurs localement (prochain lancement)", "Impossible d’enregistrer le réglage", "Vérifiez que Tovu peut enregistrer ses préférences, puis réessayez."],
  uk: ["Автоматизація робочого столу (з наступного запуску)", "Зберігати журнали помилок локально (з наступного запуску)", "Не вдалося зберегти налаштування настільного застосунку", "Перевірте, чи може Tovu зберігати свої налаштування, а потім спробуйте змінити це налаштування ще раз."],
  tr: ["Masaüstü otomasyonu (sonraki açılıştan itibaren)", "Hata kayıtlarını yerel olarak sakla (sonraki açılıştan itibaren)", "Masaüstü ayarı kaydedilemedi", "Tovu’nun tercihlerini kaydedebildiğini kontrol edin, ardından ayarı değiştirmeyi tekrar deneyin."],
  th: ["การทำงานอัตโนมัติบนเดสก์ท็อป (มีผลเมื่อเปิดแอปครั้งถัดไป)", "เก็บบันทึกข้อผิดพลาดไว้ในเครื่อง (มีผลเมื่อเปิดแอปครั้งถัดไป)", "บันทึกการตั้งค่าเดสก์ท็อปไม่ได้", "ตรวจสอบว่า Tovu บันทึกการตั้งค่าได้ แล้วลองเปลี่ยนการตั้งค่าอีกครั้ง"],
  hi: ["डेस्कटॉप ऑटोमेशन (अगली बार ऐप खोलने से)", "त्रुटियों के रिकॉर्ड इस डिवाइस पर रखें (अगली बार ऐप खोलने से)", "डेस्कटॉप सेटिंग सहेजी नहीं जा सकी", "जाँचें कि Tovu अपनी प्राथमिकताएँ सहेज सकता है, फिर सेटिंग बदलने की दोबारा कोशिश करें।"],
  ur: ["ڈیسک ٹاپ آٹومیشن (ایپ اگلی بار کھولنے پر)", "خرابیوں کے ریکارڈ اسی آلے پر رکھیں (ایپ اگلی بار کھولنے پر)", "ڈیسک ٹاپ کی سیٹنگ محفوظ نہیں ہو سکی", "چیک کریں کہ Tovu اپنی ترجیحات محفوظ کر سکتا ہے، پھر سیٹنگ دوبارہ بدلنے کی کوشش کریں۔"],
  bn: ["ডেস্কটপ অটোমেশন (পরের বার অ্যাপ চালু করলে)", "এই ডিভাইসে ত্রুটির রেকর্ড রাখুন (পরের বার অ্যাপ চালু করলে)", "ডেস্কটপ সেটিংস সংরক্ষণ করা যায়নি", "Tovu তার পছন্দগুলো সংরক্ষণ করতে পারে কি না দেখুন, তারপর আবার সেটিংস বদলানোর চেষ্টা করুন।"],
};

export function localPreferencesCopy({ locale }: { locale: string }, _optional = {}) {
  const [desktopAutomation, localFailureRecords, saveError, retry] = LOCAL_PREFERENCES_COPY[desktopLocaleKey({ locale })];
  return { desktopAutomation, localFailureRecords, saveError, retry };
}
