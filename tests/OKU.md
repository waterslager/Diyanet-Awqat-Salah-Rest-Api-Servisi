# Testler

Hesapları, Worker'ı ve dosyalar arası uyumu otomatik kontrol eder. Uygulama dosyalarına dokunmaz; tarayıcıya ve gerçek Diyanet'e ihtiyaç duymaz.

GitHub'a her yüklemede kendiliğinden çalışır: depoda **Actions** sekmesinde yeşil tik = her şey tamam, kırmızı çarpı = bir şey bozulmuş (tıklayınca hangi testin neden düştüğü görünür).

Bilgisayarda çalıştırmak için (Node 20 veya üstü):

    node --test tests/*.test.mjs

- `app.test.mjs`: vakit hesapları, geri sayım, kartlar, veri alma akışı
- `worker.test.mjs`: erişim kuralları, önbellek, günlük sınır, kesinti, kota
- `kota.test.mjs`: kota sayfasının mantığı (görünüm test edilmez)
- `tutarlilik.test.mjs`: dosyalar arası uyum ve temizlik
