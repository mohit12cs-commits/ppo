import React, { useState, useEffect } from 'react';
import { auth, db } from '../../lib/firebase';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { SiteSettings as SiteSettingsType, HdfcSettings } from '../../types';
import { DEFAULT_SITE_SETTINGS } from '../../lib/constants';
import {
  Save,
  Phone,
  BarChart3,
  HelpCircle,
  Plus,
  Trash2,
  CheckCircle2,
  CreditCard,
  Key,
  Lock,
  Eye,
  EyeOff,
  ShieldCheck,
  KeyRound
} from 'lucide-react';

export default function SiteSettings() {
  const [settings, setSettings] = useState<SiteSettingsType>(DEFAULT_SITE_SETTINGS as SiteSettingsType);

  // HDFC SmartGateway Settings State
  const [hdfcMeta, setHdfcMeta] = useState<HdfcSettings | null>(null);
  const [merchantId, setMerchantId] = useState('SG6619');
  const [paymentPageClientId, setPaymentPageClientId] = useState('hdfcmaster');
  const [baseUrl, setBaseUrl] = useState('https://smartgateway.hdfcuat.bank.in');
  const [apiKey, setApiKey] = useState('');
  const [responseKey, setResponseKey] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [showResponseKey, setShowResponseKey] = useState(false);
  const [savingHdfc, setSavingHdfc] = useState(false);
  const [hdfcMessage, setHdfcMessage] = useState<string | null>(null);
  const [hdfcError, setHdfcError] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);

  const fetchHdfcSettings = async () => {
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) return;
      const response = await fetch('/api/admin/payment-settings', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) return;
      const data = (await response.json()) as HdfcSettings;
      setHdfcMeta(data);
      if (data.merchantId) setMerchantId(data.merchantId);
      if (data.paymentPageClientId) setPaymentPageClientId(data.paymentPageClientId);
      if (data.baseUrl) setBaseUrl(data.baseUrl);
    } catch (err) {
      console.warn('Error fetching HDFC gateway settings:', err);
    }
  };

  useEffect(() => {
    async function fetchSettings() {
      try {
        const [sDoc] = await Promise.all([
          getDoc(doc(db, 'settings', 'general')),
          fetchHdfcSettings(),
        ]);

        if (sDoc.exists()) {
          const sData = sDoc.data() as SiteSettingsType;
          setSettings({ ...DEFAULT_SITE_SETTINGS, ...sData } as SiteSettingsType);
        }
      } catch (err) {
        console.warn('Error fetching settings, using baseline:', err);
      } finally {
        setLoading(false);
      }
    }
    fetchSettings();
  }, []);

  const handleSaveHdfcSettings = async () => {
    setSavingHdfc(true);
    setHdfcMessage(null);
    setHdfcError(null);

    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        throw new Error('Admin session expired. Please login again.');
      }

      const response = await fetch('/api/admin/payment-settings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          merchantId: merchantId.trim(),
          paymentPageClientId: paymentPageClientId.trim(),
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim(),
          responseKey: responseKey.trim(),
        }),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.details || data?.error || 'Unable to save HDFC settings');
      }

      setApiKey('');
      setResponseKey('');
      setHdfcMessage('HDFC SmartGateway settings updated successfully.');
      await fetchHdfcSettings();
    } catch (err: any) {
      console.error('HDFC settings save error:', err);
      setHdfcError(err?.message || 'Unable to save HDFC settings');
    } finally {
      setSavingHdfc(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveSuccess(false);

    try {
      await setDoc(doc(db, 'settings', 'general'), settings, { merge: true });
      setSaveSuccess(true);
      setTimeout(() => setSaveSuccess(false), 3500);
    } catch (err) {
      console.error('Error saving site settings:', err);
      alert('Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleAddFaq = () => {
    setSettings((prev) => ({
      ...prev,
      faqs: [...prev.faqs, { q: 'New Question', a: 'Detailed answer here...', category: 'General' }],
    }));
  };

  const handleRemoveFaq = (index: number) => {
    setSettings((prev) => ({
      ...prev,
      faqs: prev.faqs.filter((_, i) => i !== index),
    }));
  };

  const handleFaqChange = (index: number, field: 'q' | 'a', value: string) => {
    setSettings((prev) => {
      const updated = [...prev.faqs];
      updated[index] = { ...updated[index], [field]: value };
      return { ...prev, faqs: updated };
    });
  };

  if (loading) {
    return (
      <div className="p-12 text-center text-slate-400">
        <div className="w-8 h-8 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin mx-auto mb-2" />
        <span className="text-xs">Loading site configuration & gateway keys...</span>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-5xl">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight">
            Site Settings & Gateway Configuration
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Manage HDFC SmartGateway credentials, Patliputra University branding, support contacts, and public metrics
          </p>
        </div>

        {saveSuccess && (
          <div className="px-3.5 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-semibold flex items-center gap-1.5 shadow-xs">
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            <span>Site settings saved to database!</span>
          </div>
        )}
      </div>

      {/* 1. HDFC SMARTGATEWAY CONFIGURATION */}
      <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-xs relative overflow-hidden text-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-4 border-b border-slate-100 mb-5 gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-indigo-50 border border-indigo-100 text-indigo-600 flex items-center justify-center shrink-0">
              <CreditCard className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-slate-900">
                  HDFC Bank SmartGateway Settings
                </h3>
                <span
                  className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                    hdfcMeta?.isUat
                      ? 'bg-amber-50 text-amber-700 border border-amber-200'
                      : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                  }`}
                >
                  {hdfcMeta?.isUat ? 'UAT Sandbox Active' : 'Live Gateway Active'}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Configure HDFC Bank SmartGateway credentials stored securely on server / privateSettings
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-emerald-100 bg-emerald-50 px-3 py-1.5 text-emerald-700 flex items-center gap-1.5 self-start sm:self-auto">
            <ShieldCheck className="w-4 h-4" />
            <span className="text-[10px] font-extrabold uppercase tracking-wider">Bank Certified</span>
          </div>
        </div>

        <div className="space-y-4">
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-[11px] font-semibold text-amber-900">
            UAT/sandbox credentials are for testing only. Switch to your HDFC live Merchant ID, API key, client ID, and live gateway URL (<code>https://smartgateway.hdfcbank.com</code>) when accepting live production payments.
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                HDFC Merchant ID (MID) *
              </label>
              <input
                type="text"
                value={merchantId}
                onChange={(e) => setMerchantId(e.target.value)}
                placeholder="e.g. SG6619"
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-mono text-xs focus:bg-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Payment Page Client ID *
              </label>
              <input
                type="text"
                value={paymentPageClientId}
                onChange={(e) => setPaymentPageClientId(e.target.value)}
                placeholder="e.g. hdfcmaster (UAT) or your MID (Live)"
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-mono text-xs focus:bg-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block font-semibold text-slate-700 mb-1">
                Gateway Base URL *
              </label>
              <input
                type="text"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://smartgateway.hdfcuat.bank.in (UAT) or https://smartgateway.hdfcbank.com (Live)"
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-mono text-xs focus:bg-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                HDFC API Key
              </label>
              <div className="relative">
                <Key className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                <input
                  type={showApiKey ? 'text' : 'password'}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="Leave blank to keep existing API Key"
                  className="w-full pl-9 pr-10 py-2 bg-slate-50 border border-slate-200 rounded-xl font-mono text-xs focus:bg-white focus:ring-2 focus:ring-indigo-500"
                />
                <button
                  type="button"
                  onClick={() => setShowApiKey(!showApiKey)}
                  className="absolute right-3 top-2.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  {showApiKey ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Response / Checksum Key
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                <input
                  type={showResponseKey ? 'text' : 'password'}
                  value={responseKey}
                  onChange={(e) => setResponseKey(e.target.value)}
                  placeholder="Leave blank to keep existing Response Key"
                  className="w-full pl-9 pr-10 py-2 bg-slate-50 border border-slate-200 rounded-xl font-mono text-xs focus:bg-white focus:ring-2 focus:ring-indigo-500"
                />
                <button
                  type="button"
                  onClick={() => setShowResponseKey(!showResponseKey)}
                  className="absolute right-3 top-2.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  {showResponseKey ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-100 bg-slate-50 p-4 grid grid-cols-1 sm:grid-cols-4 gap-4">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Current API Key</p>
              <p className="mt-1 font-mono font-bold text-slate-900">
                {hdfcMeta?.apiKeyMasked || 'Configured via env'}
              </p>
            </div>
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Response Key</p>
              <p className="mt-1 font-mono font-bold text-slate-900">
                {hdfcMeta?.responseKeyMasked || 'Configured via env'}
              </p>
            </div>
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Config Source</p>
              <p className="mt-1 font-bold text-slate-900 capitalize">
                {hdfcMeta?.source || 'environment'}
              </p>
            </div>
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Webhook Path</p>
              <p className="mt-1 font-mono font-bold text-indigo-700">/api/payment/webhook</p>
            </div>
          </div>

          {hdfcMessage && (
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 font-bold">
              {hdfcMessage}
            </div>
          )}

          {hdfcError && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-bold">
              {hdfcError}
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="button"
              onClick={handleSaveHdfcSettings}
              disabled={savingHdfc || !merchantId.trim()}
              className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs flex items-center gap-2 shadow-xs transition disabled:opacity-50 cursor-pointer"
            >
              {savingHdfc ? <KeyRound className="w-4 h-4 animate-pulse" /> : <Save className="w-4 h-4" />}
              <span>{savingHdfc ? 'Saving HDFC Settings...' : 'Save HDFC SmartGateway Settings'}</span>
            </button>
          </div>
        </div>
      </div>

      <form onSubmit={handleSave} className="space-y-8 text-xs">
        {/* 2. Landing Page Stats Strip Configuration */}
        <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-xs">
          <div className="flex items-center gap-2 pb-4 border-b border-slate-100 mb-5">
            <BarChart3 className="w-5 h-5 text-indigo-500" />
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Landing Page Stats Strip Metrics
              </h3>
              <p className="text-[11px] text-slate-400">
                These numbers display on the public homepage to establish trust and credibility
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Students Enrolled (Count)
              </label>
              <input
                type="number"
                value={settings.statsStudentsEnrolled}
                onChange={(e) => setSettings({ ...settings, statsStudentsEnrolled: Number(e.target.value) })}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-indigo-600"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Partner Colleges (Count)
              </label>
              <input
                type="number"
                value={settings.statsColleges}
                onChange={(e) => setSettings({ ...settings, statsColleges: Number(e.target.value) })}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-indigo-600"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Universities Affiliated
              </label>
              <input
                type="number"
                value={settings.statsUniversities}
                onChange={(e) => setSettings({ ...settings, statsUniversities: Number(e.target.value) })}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-indigo-600"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Certificates Issued
              </label>
              <input
                type="number"
                value={settings.statsCertificatesIssued}
                onChange={(e) => setSettings({ ...settings, statsCertificatesIssued: Number(e.target.value) })}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-indigo-600"
              />
            </div>
          </div>
        </div>

        {/* 3. Official Contact Particulars */}
        <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-xs">
          <div className="flex items-center gap-2 pb-4 border-b border-slate-100 mb-5">
            <Phone className="w-5 h-5 text-cyan-500" />
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Contact & Support Details (Patliputra University)
              </h3>
              <p className="text-[11px] text-slate-400">
                Shown on Contact Us page, footer, and offer letters
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Support Helpline Phone
              </label>
              <input
                type="text"
                value={settings.contactPhone}
                onChange={(e) => setSettings({ ...settings, contactPhone: e.target.value })}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Official Support Email
              </label>
              <input
                type="email"
                value={settings.contactEmail}
                onChange={(e) => setSettings({ ...settings, contactEmail: e.target.value })}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Campus / Office Address
              </label>
              <input
                type="text"
                value={settings.officeAddress}
                onChange={(e) => setSettings({ ...settings, officeAddress: e.target.value })}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Working Support Hours
              </label>
              <input
                type="text"
                value={settings.supportHours}
                onChange={(e) => setSettings({ ...settings, supportHours: e.target.value })}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl"
              />
            </div>
          </div>
        </div>

        {/* 4. FAQ Accordion Manager */}
        <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-xs">
          <div className="flex items-center justify-between pb-4 border-b border-slate-100 mb-5">
            <div className="flex items-center gap-2">
              <HelpCircle className="w-5 h-5 text-indigo-500" />
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Frequently Asked Questions (FAQ) Manager
                </h3>
                <p className="text-[11px] text-slate-400">
                  Update answers rendered across Home and How-It-Works pages
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleAddFaq}
              className="px-3 py-1.5 rounded-xl bg-indigo-50 text-indigo-600 font-bold flex items-center gap-1 hover:bg-indigo-100 transition cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add FAQ</span>
            </button>
          </div>

          <div className="space-y-4">
            {settings.faqs.map((faq, idx) => (
              <div key={idx} className="p-4 rounded-2xl bg-slate-50 border border-slate-200/80 relative">
                <button
                  type="button"
                  onClick={() => handleRemoveFaq(idx)}
                  className="absolute top-3 right-3 p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                  title="Remove FAQ"
                >
                  <Trash2 className="w-4 h-4" />
                </button>

                <div className="space-y-2 pr-8">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-0.5">Question #{idx + 1}</label>
                    <input
                      type="text"
                      value={faq.q}
                      onChange={(e) => handleFaqChange(idx, 'q', e.target.value)}
                      className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg font-medium"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-0.5">Answer</label>
                    <textarea
                      rows={2}
                      value={faq.a}
                      onChange={(e) => handleFaqChange(idx, 'a', e.target.value)}
                      className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-600"
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Submit Button */}
        <div className="flex justify-end pt-2">
          <button
            type="submit"
            disabled={saving}
            className="px-6 py-3 rounded-2xl bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 text-white font-bold text-sm shadow-lg shadow-indigo-600/25 flex items-center gap-2 transition disabled:opacity-50 cursor-pointer"
          >
            {saving ? (
              <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
            ) : (
              <Save className="w-4 h-4" />
            )}
            <span>Save Site Settings</span>
          </button>
        </div>
      </form>
    </div>
  );
}
