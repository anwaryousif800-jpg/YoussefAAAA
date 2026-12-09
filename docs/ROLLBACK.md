# GlassDesk Rollback Playbook (Stage 5: Rollback & Checklist Item 12)

## هدف خطة الرجوع السريع
العودة إلى آخر إصدار مستقر خلال أقل من **60 ثانية** بدون فقدان بيانات المستخدمين.

## 1. الرجوع الفوري لإصدار الويب (Web / Cloud Run / Vercel / Firebase Hosting)
- **في Firebase Hosting**:
  ```bash
  firebase hosting:clone <SITE_ID>:<PREVIOUS_RELEASE_ID> <SITE_ID>:live
  ```
- **في Vercel**: افتح Deployments -> اختر آخر نسخة خضراء -> اضغط **Instant Rollback**.
- **في Git + إعادة البناء التلقائي**:
  ```bash
  ./scripts/rollback.sh <LAST_GOOD_TAG_OR_COMMIT>
  ```

## 2. الرجوع الآمن لقواعد Firestore (`firestore.rules`)
- القواعد محفوظة داخل Git ومفحوصة بـ ESLint في كل Commit.
- لاستعادة نسخة سابقة من القواعد فوراً:
  ```bash
  git checkout <LAST_GOOD_COMMIT> -- firestore.rules
  npx eslint firestore.rules
  firebase deploy --only firestore:rules
  ```

## 3. سياسة تغييرات قاعدة البيانات (Backwards-Compatible Migrations)
- **لا تحذف أو تغيّر نوع حقل موجود** في نفس الإصدار (استخدم نمط Expand & Contract: أضف الحقل الجديد أولاً مع دعم القديم، ثم أزل القديم في إصدار لاحق).
- جميع ملفات النسخ الاحتياطي تحمل رقم `schemaVersion: 1` وتوقيع `SHA-256` للتحقق قبل الاسترجاع.

## 4. الرجوع في تطبيقات Android APK و Windows EXE
- احتفظ بآخر نسختين موقّعتين (`GlassDesk-v1.x.apk` و `GlassDesk-v1.x-x64.exe`) في GitHub Releases.
- في حال وجود خلل في إصدار جديد على Google Play، أوقف التدرّج (Halt Rollout) فوراً.
