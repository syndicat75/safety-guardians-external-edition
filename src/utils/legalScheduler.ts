/**
 * @file legalScheduler.ts
 * @description 서버 사이드 백그라운드 법정검사·교육 만료 기한 모니터링 엔진 모듈입니다.
 *             매일 오전 9시 KST 기준으로 실행되는 node-cron 일정을 정의하고,
 *             만료 90일, 60일, 30일, 7일 전 및 만료 당일, 기한 초과 레코드를 식별하여
 *             시스템 내 통합 알림 데이터를 생성하고 담당자에게 이메일(Nodemailer)을 자동 발송합니다.
 */

import cron from 'node-cron';
import nodemailer from 'nodemailer';
import { initializeApp, getApps, getApp } from 'firebase/app';
import { getFirestore, collection, getDocs, doc, setDoc } from 'firebase/firestore';
import { logFunctionCall, logEvent } from './logger';
import { getKSTTodayString, getDaysDifference } from './legalUtils';

/**
 * 서버 측 전용 독립형 Firebase 앱 가동 도구입니다.
 * @function initServerFirebase
 * @returns {any} Firestore 데이터베이스 인스턴스
 */
function initServerFirebase() {
  logFunctionCall('legalScheduler.initServerFirebase');
  try {
    // External Edition: 설정 파일 대신 환경변수(VITE_FIREBASE_*)를 사용합니다.
    const firebaseConfig = {
      apiKey: process.env.VITE_FIREBASE_API_KEY || '',
      authDomain: process.env.VITE_FIREBASE_AUTH_DOMAIN || '',
      projectId: process.env.VITE_FIREBASE_PROJECT_ID || '',
      storageBucket: process.env.VITE_FIREBASE_STORAGE_BUCKET || '',
      messagingSenderId: process.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
      appId: process.env.VITE_FIREBASE_APP_ID || '',
      firestoreDatabaseId: process.env.VITE_FIREBASE_DATABASE_ID || '(default)',
    };
    if (!firebaseConfig.projectId || !firebaseConfig.apiKey) {
      throw new Error('VITE_FIREBASE_PROJECT_ID / VITE_FIREBASE_API_KEY 환경변수가 설정되지 않았습니다.');
    }

    // 중복 초기화 방지 보호 조치
    const { firestoreDatabaseId: _dbId, ...appOptions } = firebaseConfig;
    const app = getApps().length === 0 ? initializeApp(appOptions) : getApp();
    const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
    
    logEvent('SERVER_FIREBASE_INIT_SUCCESS', `Firestore initialized in background daemon for Database ID: ${firebaseConfig.firestoreDatabaseId}`);
    return db;
  } catch (err) {
    console.error('[SERVER_FIREBASE_INIT_ERROR]', err);
    throw err;
  }
}

/**
 * 만료 예정 경보 메일을 수신자들에게 SMTP를 사용하여 실 발송 처리합니다.
 * @function sendExpiryNotificationEmail
 * @param {string} recipient - 수신 이메일 주소
 * @param {string} subject - 이메일 제목
 * @param {string} textContent - 플레인 텍스트 이메일 본문
 * @returns {Promise<boolean>} 이메일 발송 성공 여부
 */
export async function sendExpiryNotificationEmail(recipient: string, subject: string, textContent: string): Promise<boolean> {
  logFunctionCall('legalScheduler.sendExpiryNotificationEmail', { recipient, subject });
  
  const host = process.env.SMTP_HOST;
  const port = parseInt(process.env.SMTP_PORT || '587');
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const from = process.env.SMTP_FROM || process.env.SMTP_USER || '';

  // SMTP 필수 구성 요소 누락 확인
  if (!host || !user || !pass) {
    console.warn('[SMTP_Bypassed] SMTP 환경변수(SMTP_HOST, SMTP_USER, SMTP_PASS)가 정식 정의되지 않아 이메일 전송을 로그로 기록 대체합니다.');
    console.log(`[REAL_MAIL_EMULATION] TO: ${recipient}\nSUBJECT: ${subject}\nCONTENT:\n${textContent}\n-----------------------`);
    return false;
  }

  try {
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465, // SSL 전용 포트
      auth: { user, pass }
    });

    const info = await transporter.sendMail({
      from,
      to: recipient,
      subject,
      text: textContent,
      html: textContent.replace(/\n/g, '<br />')
    });

    logEvent('EMAIL_DISPATCH_SUCCESS', `Email sent successfully to ${recipient}. Message ID: ${info.messageId}`);
    return true;
  } catch (err) {
    console.error('[EMAIL_DISPATCH_FAILURE] Failed to dispatch SMTP mail:', err);
    return false;
  }
}

/**
 * 모든 에셋 및 선임자 교육 일정의 만료일을 심층 점검하고 알림을 전파하는 통합 검증 루프입니다.
 * @function runLegalExpiryCheckSweep
 * @returns {Promise<void>}
 */
export async function runLegalExpiryCheckSweep(): Promise<void> {
  logFunctionCall('legalScheduler.runLegalExpiryCheckSweep');
  const todayStr = getKSTTodayString();
  console.log(`[LEGAL_SWEEP] Starting scheduled compliance check run for today: ${todayStr}`);

  try {
    const db = initServerFirebase();

    // 1. 사업장 메타 맵 하이드레이션
    const workplacesMap = new Map<string, string>();
    try {
      const wpSnap = await getDocs(collection(db, 'workplace_status'));
      wpSnap.forEach(docSnap => {
        const data = docSnap.data();
        if (data.workplaceName) {
          workplacesMap.set(docSnap.id, data.workplaceName);
        }
      });
    } catch (e) {
      console.warn('Failed to query workplace metadata from Firestore. Bypassing names...', e);
    }

    // 2. 알림 발송 대상 관리자 및 안전보건 담당자 이메일 목록 하이드레이션
    const recipientEmails: string[] = [];
    try {
      const userSnap = await getDocs(collection(db, 'user_accounts'));
      userSnap.forEach(docSnap => {
        const u = docSnap.data();
        if (u.isActive !== false && u.email) {
          recipientEmails.push(u.email);
        }
      });
    } catch (e) {
      console.warn('Failed to query active user emails from Firestore.', e);
    }

    // 디폴트 수신처 자산 확보
    // 수신 대상이 없으면 메일 발송을 생략합니다 (External Edition: 임의 기본 수신처 없음)

    // 3. 설비검사 만료 기한 점검
    const assetsSnap = await getDocs(collection(db, 'legal_inspection_assets'));
    let assetAlertsTriggered = 0;

    for (const docSnap of assetsSnap.docs) {
      const asset = docSnap.data();
      if (asset.deleted === true || !asset.nextInspectionDate) continue;

      const diffDays = getDaysDifference(todayStr, asset.nextInspectionDate);
      const siteName = workplacesMap.get(asset.siteId) || '지정 사업장';

      // 만료 구간에 걸렸는지 정밀 대조 (90, 60, 30, 7일 전, 만료 당일, 혹은 기한초과)
      let alertLevel: 'info' | 'warning' | 'expired' | null = null;
      let alertMsg = '';

      if (diffDays === 90 || diffDays === 60 || diffDays === 30) {
        alertLevel = 'info';
        alertMsg = `법정검사 만료가 ${diffDays}일 남았습니다.`;
      } else if (diffDays === 7) {
        alertLevel = 'warning';
        alertMsg = `법정검사 만료 임박(7일 전) 긴급 사전 점검 일정을 편성하십시오.`;
      } else if (diffDays === 0) {
        alertLevel = 'expired';
        alertMsg = `법정검사 만료 당일입니다! 오늘 내로 정기검사 이행조치가 완료되어야 합니다.`;
      } else if (diffDays < 0) {
        // 기한초과 시에는 매주 월요일(또는 지속) 발생 시키기 위해 특정 차를 조건으로 설정하거나 상시 로깅
        alertLevel = 'expired';
        alertMsg = `법정검사 기한을 ${Math.abs(diffDays)}일 초과하여 운영중입니다! 즉시 운용정지 조치 또는 정기검사 실적을 등록해 주십시오.`;
      }

      if (alertLevel) {
        assetAlertsTriggered++;
        const notificationId = `NOTIF_ASSET_${asset.id}_D${diffDays}_${todayStr}`;
        const notificationPayload = {
          id: notificationId,
          siteId: asset.siteId,
          targetType: 'asset',
          targetId: asset.id,
          title: `⚠️ [법정설비 안전경보] ${asset.equipmentName}`,
          message: `[${siteName}] ${asset.equipmentName} 설비의 ${alertMsg} (차기만료일: ${asset.nextInspectionDate})`,
          level: alertLevel,
          diffDays,
          createdAt: new Date().toISOString(),
          isRead: false
        };

        // Firestore에 내부 영속화 알림 저장
        await setDoc(doc(db, 'notifications', notificationId), notificationPayload);

        // 담당자들에게 메일 발송
        for (const email of recipientEmails) {
          const mailSubject = `[안전보건알림] [${siteName}] 법정 안전검사 기한 경고: ${asset.equipmentName}`;
          const mailContent = `
[안전보건 법정검사 기한 도래 알림]

안녕하십니까, 안전보건 수호시스템 백엔드 모니터입니다.
[ ${siteName} ] 사업장 내의 중요 법정 안전검사 설비에 대해 아래와 같이 만료 위험 경보가 발생하여 이메일을 자동 Disptach합니다.

■ 설비구분: ${asset.equipmentCategory}
■ 설 비 명: ${asset.equipmentName}
■ 자산코드: ${asset.equipmentNumber || '미지정'}
■ 설처위치: ${asset.installationLocation}
■ 경보내용: ${alertMsg}
■ 차기 안전검사 마감일: ${asset.nextInspectionDate}
■ 남은 일수(D-Day): D-${diffDays} 일

안전보건법 제36조에 근거하여, 법정검사 미이행 시 행정처분 및 과태료가 발생하오니 기한을 준수하여 이행 실적을 완료하여 주시기 바랍니다.
감사합니다.
          `.trim();
          await sendExpiryNotificationEmail(email, mailSubject, mailContent);
        }
      }
    }

    // 4. 선임자 교육만료 기한 점검
    const trainingSnap = await getDocs(collection(db, 'legal_training_records'));
    let trainingAlertsTriggered = 0;

    for (const docSnap of trainingSnap.docs) {
      const train = docSnap.data();
      if (train.deleted === true || !train.nextTrainingDate) continue;

      const diffDays = getDaysDifference(todayStr, train.nextTrainingDate);
      const siteName = workplacesMap.get(train.siteId) || '지정 사업장';

      let alertLevel: 'info' | 'warning' | 'expired' | null = null;
      let alertMsg = '';

      if (diffDays === 90 || diffDays === 60 || diffDays === 30) {
        alertLevel = 'info';
        alertMsg = `법정 선임직 교육 만료가 ${diffDays}일 남았습니다.`;
      } else if (diffDays === 7) {
        alertLevel = 'warning';
        alertMsg = `법정 선임직 교육 수료기한이 7일 전으로 긴급 임박하였습니다.`;
      } else if (diffDays === 0) {
        alertLevel = 'expired';
        alertMsg = `법정 선임 교육 이수 당일입니다! 금일 수료 성적서를 수수하여야 선임 자격이 보존됩니다.`;
      } else if (diffDays < 0) {
        alertLevel = 'expired';
        alertMsg = `법정 직무교육 유효 기한을 ${Math.abs(diffDays)}일 초과하여 지적 대상입니다. 즉시 대외 위탁 교육 수료 실적을 수록하여 주십시오.`;
      }

      if (alertLevel) {
        trainingAlertsTriggered++;
        const notificationId = `NOTIF_TRAIN_${train.id}_D${diffDays}_${todayStr}`;
        const notificationPayload = {
          id: notificationId,
          siteId: train.siteId,
          targetType: 'training',
          targetId: train.id,
          title: `🎓 [법정직무교육 위험경보] ${train.targetName}님`,
          message: `[${siteName}] 선임담당자 ${train.targetName}님의 ${alertMsg} (차기교육기한: ${train.nextTrainingDate})`,
          level: alertLevel,
          diffDays,
          createdAt: new Date().toISOString(),
          isRead: false
        };

        // Firestore에 내부 영속화 알림 저장
        await setDoc(doc(db, 'notifications', notificationId), notificationPayload);

        // 담당자 메일 발송
        for (const email of recipientEmails) {
          const mailSubject = `[안전보건알림] [${siteName}] 법정 선임교육 수료기한 경고: ${train.targetName} (${train.trainingType})`;
          const mailContent = `
[안전보건 임직원 선임교육 기한 도래 알림]

안녕하십니까, 안전보건 수호시스템 백엔드 모니터입니다.
[ ${siteName} ] 사업장 소속 법정선임 관리감독자 등의 직무교육 만료 경보가 아래와 같이 식별되었습니다.

■ 선임직무: ${train.trainingType}
■ 수 혜 자: ${train.targetName}
■ 교육과정: ${train.trainingName}
■ 경보내용: ${alertMsg}
■ 차기 수료 한계일: ${train.nextTrainingDate}
■ 기한 차이(D-Day): D-${diffDays} 일

산업안전보건법 제32조에 따라, 법정 선임 조직원은 주기적 정기 보수교육을 의무 수강해야 합니다. 즉시 이수 처리를 단속해 주시기 바랍니다.
감사합니다.
          `.trim();
          await sendExpiryNotificationEmail(email, mailSubject, mailContent);
        }
      }
    }

    logEvent('LEGAL_SWEEP_COMPLETED', `Completed legal sweep check. Assets Alert Triggered: ${assetAlertsTriggered}, Trainings Alert Triggered: ${trainingAlertsTriggered}`);
  } catch (err) {
    console.error('[LEGAL_SWEEP_ERROR] Scheduled compliance verification failed:', err);
  }
}

/**
 * Node Express 가동 시 백그라운드 스케줄 크론 스레드를 시작합니다.
 * @function startLegalCronJob
 */
export function startLegalCronJob(): void {
  logFunctionCall('legalScheduler.startLegalCronJob');
  
  // 매일 오전 9시 정각 (대한민국 시간 기준)으로 스케줄링
  cron.schedule('0 9 * * *', () => {
    console.log('[CRON_TRIGGERED] It is 09:00 AM KST. Initiating daily legal compliance sweep.');
    runLegalExpiryCheckSweep();
  }, {
    scheduled: true,
    timezone: 'Asia/Seoul'
  } as any);

  logEvent('LEGAL_CRON_STARTED', 'Legal expiration verification daemon has been scheduled successfully for 09:00 AM Asia/Seoul.');
}
