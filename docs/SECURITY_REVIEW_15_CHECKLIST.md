# GlassDesk — 15-Point Pre-Launch Security & Operations Review (Stage 2: Review)

| # | البند | الحالة | التحقق والتطبيق في GlassDesk |
|---|-------|--------|------------------------------|
| 01 | RLS / قواعد الأمان مفعّلة على كل جدول بدون صلاحيات مفتوحة | مكتمل | `firestore.rules` يبدأ بحظر شامل `allow read, write: if false;` ولا توجد أي قاعدة مفتوحة (`if true`). مفحوص عبر `@firebase/eslint-plugin-security-rules`. |
| 02 | كل يوزر بيشوف بياناته هو بس (IDOR) | مكتمل | كل عمليات `get` و `list` على `/users`, `/devices`, `/transfers`, `/errorLogs` مقيّدة بـ `ownerUid == request.auth.uid`. و `/sessions` مقيّدة بالـ `hostUid` أو `viewerUid`. |
| 03 | الصلاحيات متأكدة في السيرفر / Rules مش بإخفاء الزرار | مكتمل | كل صلاحيات الملكية والتحقق من الهوية والتحقق من الحقول وتوقيت السيرفر `request.time` مفروضة بالكامل داخل `firestore.rules`. |
| 04 | الـ CORS مش مفتوح لأي موقع (`*`) | مكتمل | لا يوجد أي `Access-Control-Allow-Origin: *` أو `cors()` مفتوح في المشروع. التواصل المباشر مع Firebase و WebRTC مؤمّن بدومينات معتمدة. |
| 05 | مفيش أي Key سري في كود الفرونت | مكتمل | فحص كامل لـ `src/` يؤكد عدم وجود أي `sk_` أو `service_role` أو مفاتيح خاصة. ملف `firebase-applet-config.json` يحتوي فقط على إعدادات العميل العامة المحمية بقواعد Firestore. |
| 06 | ملف `.env` غير مرفوع وموجود في `.gitignore` | مكتمل | `.gitignore` يحظر `.env*` (مع إبقاء `.env.example`) إضافة إلى مفاتيح توقيع أندرويد `*.keystore`, `*.jks`, وملفات النسخ الاحتياطي `glassdesk-backup-*.json`. |
| 07 | منع التكرار (Idempotency) عند الضغط المزدوج أو انقطاع النت | مكتمل | تطبيق `IdempotencyGuard` في `src/lib/rateLimiter.ts` لمنع تكرار تسجيل الدخول وبدء/انضمام الجلسات وتسجيل الأجهزة (`deviceId` ثابت). (الدفع غير مفعّل حالياً). |
| 08 | التحقق من السيرفر (Server Timestamps / Webhooks) | مكتمل | جميع التواريخ في Firestore مفروضة عبر `request.time` في السيرفر (`serverTimestamp()`). عند إضافة دفع مستقبلاً يُربط عبر Webhook موقّع فقط. |
| 09 | كل مكتبة في `package.json` حقيقية ومعروفة | مكتمل | مراجعة كاملة لـ `package.json`: جميع الحزم رسمية وموثوقة (`react`, `firebase`, `vite`, `tailwindcss`, `lucide-react`, `motion`, `@firebase/eslint-plugin-security-rules`). |
| 10 | رسائل الخطأ للمستخدم لا تكشف تفاصيل داخلية | مكتمل | تطبيق `src/lib/errorSanitizer.ts` وتحديث `ErrorBoundary.tsx`: المستخدم يرى رسالة عربية واضحة + رمز مرجعي (`ERR-XXXXXX`) فقط بدون مسارات أو Stack Traces. |
| 11 | حد لعدد الطلبات (Rate Limiting) | مكتمل | تطبيق `SlidingWindowRateLimiter` في `src/lib/rateLimiter.ts` لحماية تسجيل الدخول ومحاولات تخمين رموز الجلسات (5 محاولات/دقيقة) وإنشاء الجلسات وإرسال الملفات. |
| 12 | خطة Rollback سريعة في دقيقة واحدة | مكتمل | توثيق `docs/ROLLBACK.md` + سكربت `scripts/rollback.sh` للرجوع الفوري لإصدار Git السابق واسترجاع قواعد Firestore. |
| 13 | نظام Logs و Observability لمعرفة الأعطال فوراً | مكتمل | بناء `src/lib/observability.ts` لالتقاط أخطاء `window.onerror` و `unhandledrejection` و React و WebRTC وحفظها منقّحة في `/errorLogs` مع لوحة متابعة داخل التطبيق. |
| 14 | معرفة التكلفة وحدود الصرف (Cost & Quota) | مكتمل | توثيق `docs/COST_AND_QUOTA.md` مع فرض `limit(...)` على كل استعلامات Firestore، ونقل الفيديو والملفات P2P عبر WebRTC بتكلفة صفرية على خوادم Firebase. |
| 15 | Backup للداتابيز مع اختبار الاسترجاع (Restore) | مكتمل | بناء محرك النسخ الاحتياطي الموقّع بـ SHA-256 (`src/lib/backupRestore.ts`) مع اختبار استرجاع تجريبي (Dry-Run) واسترجاع فعلي داخل تبويب الجاهزية والإطلاق. |
