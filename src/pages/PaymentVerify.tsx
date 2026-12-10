import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { auth, db } from '../lib/firebase';
import { doc, setDoc } from 'firebase/firestore';
import { useAuth } from '../components/AuthContext';
import { CheckCircle2, XCircle, Loader2, ArrowRight, Home, RefreshCw } from 'lucide-react';

export default function PaymentVerify() {
  const MAX_VERIFICATION_ATTEMPTS = 30;
  const VERIFICATION_RETRY_MS = 10_000;
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { refreshProfile } = useAuth();

  const [state, setState] = useState<'verifying' | 'success' | 'failed'>('verifying');
  const [message, setMessage] = useState('Verifying your payment with HDFC Bank...');
  const [returnDestination, setReturnDestination] = useState<string>('/dashboard');
  const [details, setDetails] = useState<{
    paymentId?: string;
    orderId?: string;
    amount?: number;
    amountFormatted?: string;
    currency?: string;
    gatewayStatus?: string;
  } | null>(null);

  const isVerifyingRef = useRef(false);

  const getSafeReturnPath = (raw: string | null) => {
    if (!raw || !raw.startsWith('/') || raw.startsWith('//')) {
      return '/dashboard';
    }
    return raw;
  };

  const getAuthToken = useCallback(async (): Promise<string> => {
    try {
      await auth.authStateReady();
    } catch {
      // ignore
    }

    if (auth.currentUser) {
      try {
        return await auth.currentUser.getIdToken();
      } catch {
        // Fallback
      }
    }

    return new Promise((resolve) => {
      const unsubscribe = auth.onAuthStateChanged(async (currentUser) => {
        unsubscribe();
        if (currentUser) {
          try {
            const token = await currentUser.getIdToken();
            resolve(token);
          } catch {
            resolve('');
          }
        } else {
          resolve('');
        }
      });

      setTimeout(() => resolve(''), 1500);
    });
  }, []);

  const runVerification = useCallback(
    async (attempt = 1) => {
      const callbackOrderId =
        searchParams.get('order_id') || searchParams.get('orderId') || searchParams.get('id');
      const orderId = sessionStorage.getItem('hdfcPaymentOrderId') || callbackOrderId;

      if (!orderId) {
        setState('failed');
        setMessage('No order identifier received from payment gateway.');
        return;
      }

      if (attempt === 1) {
        setState('verifying');
        setMessage('Verifying your payment with HDFC Bank...');
      } else {
        setMessage(
          `Waiting for HDFC Bank confirmation (attempt ${attempt} of ${MAX_VERIFICATION_ATTEMPTS}). You can approve the UPI request now.`
        );
      }

      const allParams: Record<string, string> = {};
      searchParams.forEach((val, key) => {
        allParams[key] = val;
      });

      try {
        const idToken = await getAuthToken();
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
        };
        if (idToken) {
          headers['Authorization'] = `Bearer ${idToken}`;
        }

        const response = await fetch('/api/payment/verify', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            ...allParams,
            order_id: orderId,
            orderToken: sessionStorage.getItem('hdfcOrderToken') || undefined,
          }),
        });

        const result = await response.json();

        if (response.ok && result.status === 'success') {
          try {
            await auth.authStateReady();
          } catch {
            // ignore
          }

          if (result.persistedByServer !== true && result.userId) {
            const nowIso = new Date().toISOString();
            const verifiedOrderId = String(result.orderId || orderId);
            const verifiedPaymentId = String(result.paymentId || result.hdfcPaymentId || verifiedOrderId);
            const amountNum = Number(result.amount || 1000);
            const isAuthedOwner = auth.currentUser?.uid === result.userId;

            try {
              const userPatch: Record<string, any> = isAuthedOwner
                ? {
                    isPaid: true,
                    hasPaid: true,
                    paymentStatus: 'success',
                    paymentAmount: amountNum,
                    paymentVerifiedAt: nowIso,
                    paymentGateway: 'hdfc',
                    orderId: verifiedOrderId,
                    paymentId: verifiedPaymentId,
                    hdfcOrderId: verifiedOrderId,
                    hdfcPaymentId: verifiedPaymentId,
                    razorpayOrderId: verifiedOrderId,
                    razorpayPaymentId: verifiedPaymentId,
                    updatedAt: nowIso,
                  }
                : {
                    isPaid: true,
                    hasPaid: true,
                    paymentStatus: 'success',
                    paymentAmount: amountNum,
                    paymentVerifiedAt: nowIso,
                    razorpayOrderId: verifiedOrderId,
                    razorpayPaymentId: verifiedPaymentId,
                    updatedAt: nowIso,
                  };
              await setDoc(doc(db, 'users', result.userId), userPatch, { merge: true });

              try {
                await setDoc(
                  doc(db, 'payments', verifiedPaymentId),
                  {
                    id: verifiedPaymentId,
                    userId: result.userId,
                    studentName: result.studentName || '',
                    studentEmail: result.studentEmail || '',
                    college: result.college || '',
                    paymentGateway: 'hdfc',
                    orderId: verifiedOrderId,
                    paymentId: verifiedPaymentId,
                    hdfcOrderId: verifiedOrderId,
                    hdfcPaymentId: verifiedPaymentId,
                    razorpayOrderId: verifiedOrderId,
                    razorpayPaymentId: verifiedPaymentId,
                    amount: amountNum,
                    amountPaise: Math.round(amountNum * 100),
                    currency: result.currency || 'INR',
                    status: 'success',
                    gatewayStatus: result.gatewayStatus || 'CHARGED',
                    verifiedBy: 'hdfc_client_sync',
                    timestamp: nowIso,
                  },
                  { merge: true }
                );
              } catch (payDocErr) {
                console.warn('Payment receipt doc sync note:', payDocErr);
              }
            } catch (syncErr) {
              console.warn('Client payment Firestore sync warning:', syncErr);
            }
          }

          sessionStorage.removeItem('hdfcPaymentOrderId');
          sessionStorage.removeItem('hdfcOrderToken');
          const safeReturnTo = getSafeReturnPath(sessionStorage.getItem('paymentReturnTo'));
          sessionStorage.removeItem('paymentReturnTo');
          setReturnDestination(auth.currentUser ? safeReturnTo : '/login?paid=true');
          try {
            await refreshProfile();
          } catch {
            // Profile will refresh on dashboard navigation
          }
          setState('success');
          setMessage(result.message || 'Payment verified successfully with HDFC Bank SmartGateway!');
          setDetails({
            paymentId: result.paymentId || result.hdfcPaymentId || orderId,
            orderId: result.orderId || orderId,
            amount: result.amount,
            amountFormatted: result.amountFormatted,
            currency: result.currency || 'INR',
            gatewayStatus: result.gatewayStatus || 'CHARGED',
          });
          return;
        }

        const isPending =
          result?.gatewayStatus === 'PENDING' ||
          result?.gatewayStatus === 'AUTHORIZING' ||
          result?.gatewayStatus === 'PENDING_VBV' ||
          result?.gatewayStatus === 'NEW' ||
          result?.gatewayStatus === 'CREATED' ||
          result?.gatewayStatus === 'INITIATED';

        if (isPending && attempt < MAX_VERIFICATION_ATTEMPTS) {
          setTimeout(() => {
            runVerification(attempt + 1);
          }, VERIFICATION_RETRY_MS);
          return;
        }

        setDetails({
          orderId: result?.orderId || orderId,
          amount: result?.amount,
          amountFormatted: result?.amountFormatted,
          currency: result?.currency || 'INR',
          gatewayStatus: result?.gatewayStatus || 'FAILED',
        });
        setState('failed');
        setMessage(
          isPending
            ? 'HDFC did not confirm a payment within five minutes. You can return and start a new payment attempt.'
            : result.message ||
                result.details ||
                result.error ||
                'Payment was not charged or was declined by bank.'
        );
      } catch (err: any) {
        if (attempt < MAX_VERIFICATION_ATTEMPTS) {
          setTimeout(() => {
            runVerification(attempt + 1);
          }, VERIFICATION_RETRY_MS);
          return;
        }

        setState('failed');
        setMessage(err?.message || 'Network error while contacting payment verification service.');
      }
    },
    [searchParams, getAuthToken, refreshProfile]
  );

  useEffect(() => {
    if (isVerifyingRef.current) return;
    isVerifyingRef.current = true;
    runVerification(1);
  }, [runVerification]);

  const formatInrAmount = (val?: number, formatted?: string) => {
    if (formatted && !Number.isNaN(Number(formatted))) {
      return `₹${Number(formatted).toLocaleString('en-IN', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`;
    }
    if (val !== undefined && val !== null && !Number.isNaN(Number(val))) {
      return `₹${Number(val).toLocaleString('en-IN', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`;
    }
    return null;
  };

  const formattedAmount = formatInrAmount(details?.amount, details?.amountFormatted);

  return (
    <div className="min-h-screen pt-24 pb-16 bg-slate-50 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-3xl shadow-xl border border-slate-200/80 p-8 text-center space-y-6">
        {state === 'verifying' && (
          <div className="space-y-4">
            <div className="w-16 h-16 bg-indigo-50 text-indigo-600 rounded-full flex items-center justify-center mx-auto">
              <Loader2 className="w-8 h-8 animate-spin" />
            </div>
            <h2 className="text-xl font-extrabold text-slate-900">Verifying Payment</h2>
            <p className="text-sm text-slate-600 font-medium">{message}</p>
            <p className="text-xs text-slate-400">Please do not refresh or close this window...</p>
          </div>
        )}

        {state === 'success' && (
          <div className="space-y-4">
            <div className="w-16 h-16 bg-emerald-50 text-emerald-600 rounded-full flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-10 h-10" />
            </div>
            <h2 className="text-xl font-extrabold text-slate-900">Payment Successful!</h2>
            <p className="text-sm text-emerald-700 font-semibold">{message}</p>

            {details && (
              <div className="bg-slate-50 border border-slate-200/80 rounded-2xl p-4 text-xs space-y-2 text-left font-mono">
                {details.orderId && (
                  <div className="flex justify-between gap-2 text-slate-800">
                    <span className="font-sans font-bold text-slate-500">Order Number:</span>
                    <span className="font-bold text-slate-900 break-all">{details.orderId}</span>
                  </div>
                )}
                {formattedAmount && (
                  <div className="flex justify-between gap-2 text-slate-800">
                    <span className="font-sans font-bold text-slate-500">Amount Paid:</span>
                    <span className="font-sans font-black text-emerald-700">{formattedAmount}</span>
                  </div>
                )}
                {details.paymentId && (
                  <div className="flex justify-between gap-2 text-slate-600">
                    <span className="font-sans font-semibold text-slate-500">Transaction ID:</span>
                    <span className="break-all">{details.paymentId}</span>
                  </div>
                )}
                <div className="flex justify-between gap-2 text-slate-600">
                  <span className="font-sans font-semibold text-slate-500">Status:</span>
                  <span className="font-bold text-emerald-700">
                    {details.gatewayStatus || 'CHARGED'} (SUCCESS)
                  </span>
                </div>
              </div>
            )}

            <button
              onClick={async () => {
                try {
                  await auth.authStateReady();
                  await refreshProfile();
                } catch {
                  // ignore
                }
                const dest = auth.currentUser
                  ? returnDestination === '/login?paid=true'
                    ? '/dashboard'
                    : returnDestination
                  : '/login?paid=true';
                navigate(dest, { replace: true });
              }}
              className="w-full h-12 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs uppercase tracking-wider rounded-2xl flex items-center justify-center gap-2 cursor-pointer transition"
            >
              <span>Continue to Dashboard</span>
              <ArrowRight size={16} />
            </button>
          </div>
        )}

        {state === 'failed' && (
          <div className="space-y-4">
            <div className="w-16 h-16 bg-rose-50 text-rose-600 rounded-full flex items-center justify-center mx-auto">
              <XCircle className="w-10 h-10" />
            </div>
            <h2 className="text-xl font-extrabold text-slate-900">
              Payment Verification Pending or Failed
            </h2>
            <p className="text-sm text-rose-600 font-medium">{message}</p>

            {details && (
              <div className="bg-slate-50 border border-slate-200/80 rounded-2xl p-4 text-xs space-y-2 text-left font-mono">
                {details.orderId && (
                  <div className="flex justify-between gap-2 text-slate-800">
                    <span className="font-sans font-bold text-slate-500">Order Number:</span>
                    <span className="font-bold text-slate-900 break-all">{details.orderId}</span>
                  </div>
                )}
                {formattedAmount && (
                  <div className="flex justify-between gap-2 text-slate-800">
                    <span className="font-sans font-bold text-slate-500">Amount:</span>
                    <span className="font-sans font-bold text-slate-900">{formattedAmount}</span>
                  </div>
                )}
                {details.gatewayStatus && (
                  <div className="flex justify-between gap-2 text-rose-700">
                    <span className="font-sans font-semibold text-slate-500">Status:</span>
                    <span className="font-bold">{details.gatewayStatus}</span>
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-col gap-2 pt-2">
              <button
                onClick={() => runVerification(1)}
                className="w-full h-11 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs uppercase tracking-wider rounded-2xl flex items-center justify-center gap-2 cursor-pointer transition"
              >
                <RefreshCw size={16} />
                <span>Check Again</span>
              </button>
              <button
                onClick={() => navigate('/payment', { replace: true })}
                className="w-full h-11 border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-bold text-xs uppercase tracking-wider rounded-2xl flex items-center justify-center gap-2 cursor-pointer transition"
              >
                <Home size={16} />
                <span>Return to Payment</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
