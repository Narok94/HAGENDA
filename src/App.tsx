import React, { useState, useEffect } from 'react';
import { Calendar, Dumbbell, Target, User, Settings, Camera, X, ExternalLink, Flame, Trophy, Sparkles, Bell, BellRing, Apple, Cloud, CloudOff, Plus, Home, ListTodo, MoreHorizontal, ChevronRight, ArrowLeft, Megaphone } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import AgendaTab, { type AgendaHomeAction } from './components/AgendaTab';
import AcademiaTab from './components/AcademiaTab';
import DietaTab from './components/DietaTab';
import CalendarTab from './components/CalendarTab';
import MarketingTab, { MarketingToday } from './components/MarketingTab';
import { useMarketing } from './hooks/useMarketing';
import { Task } from './types';
import { useAppViewport } from './hooks/useAppViewport';
import ViewportDiagnostics from './components/ViewportDiagnostics';
import TaskSyncStatus from './components/TaskSyncStatus';
import { useTaskSyncLifecycle } from './hooks/useTaskSync';

export default function App() {
  const marketing = useMarketing();
  useAppViewport();
  useTaskSyncLifecycle();
  const [activeTab, setActiveTab] = useState<'calendario' | 'agenda' | 'mais' | 'marketing' | 'academia' | 'dieta'>('agenda');
  useEffect(() => { document.querySelector('.hagenda-app-shell > main')?.scrollTo(0, 0); }, [activeTab]);
  const [homeAction, setHomeAction] = useState<AgendaHomeAction | null>(null);
  const [calendarTasks, setCalendarTasks] = useState<Task[] | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [openNewTaskTrigger, setOpenNewTaskTrigger] = useState<number>(0);
  useEffect(() => {
    if (new URLSearchParams(location.search).get('activity') === 'water_daily') setActiveTab('dieta');
  }, []);

  const [agendaNow, setAgendaNow] = useState(() => new Date());
  useEffect(() => {
    const refresh = () => setAgendaNow(new Date());
    refresh();
    const timer = window.setInterval(refresh, 30000);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, []);
  const agendaGreeting = agendaNow.getHours() < 12 ? 'Bom dia' : agendaNow.getHours() < 18 ? 'Boa tarde' : 'Boa noite';

  // DB status state for header
  const [dbStatus, setDbStatus] = useState<{ connected: boolean; mode: string }>({ connected: false, mode: 'loading' });

  const checkDbStatus = async () => {
    try {
      const res = await fetch('/api/db-status');
      if (res.ok) {
        const status = await res.json();
        setDbStatus(status);
      } else {
        setDbStatus({ connected: false, mode: 'error' });
      }
    } catch (error) {
      setDbStatus({ connected: false, mode: 'offline' });
    }
  };

  useEffect(() => {
    checkDbStatus();
  }, []);

  // Format current Portuguese date string
  const dateDisplay = React.useMemo(() => {
    const d = new Date();
    const options: Intl.DateTimeFormatOptions = { weekday: 'long', day: 'numeric', month: 'short' };
    const raw = d.toLocaleDateString('pt-BR', options).toUpperCase();
    return raw.replace('.', '');
  }, []);

  // Push Notifications State
  const [pushStatus, setPushStatus] = useState<'idle' | 'loading' | 'success' | 'error' | 'denied'>('idle');
  const [pushMessage, setPushMessage] = useState<string>('');
  const [isSubscribed, setIsSubscribed] = useState<boolean>(false);

  function urlBase64ToUint8Array(base64String: string) {
    const cleanStr = base64String.trim().replace(/^["']|["']$/g, '');
    const padding = '='.repeat((4 - (cleanStr.length % 4)) % 4);
    const base64 = (cleanStr + padding)
      .replace(/-/g, '+')
      .replace(/_/g, '/');

    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);

    for (let i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
  }

  // Garante SW registrado + inscrição push válida e (re)envia a inscrição ao
  // servidor. Não pede permissão: quem chama decide (botão pede antes; a
  // abertura do app só chama se a permissão já estiver concedida). Isso evita
  // depender de clique diário quando o iOS rotaciona/expira a inscrição ou o
  // servidor apaga uma inscrição morta (404/410).
  const ensurePushSubscription = async () => {
    if (!('serviceWorker' in navigator)) {
      throw new Error('Service Workers não são suportados por este navegador.');
    }

    const registration = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;

    let vapidPublicKey = (import.meta as any).env.VITE_VAPID_PUBLIC_KEY;
    if (!vapidPublicKey || vapidPublicKey === 'undefined' || vapidPublicKey.trim() === '') {
      throw new Error('A variável VITE_VAPID_PUBLIC_KEY não está definida ou está vazia nas variáveis de ambiente na Vercel.');
    }
    vapidPublicKey = vapidPublicKey.trim().replace(/^["']|["']$/g, '');

    let appServerKey: Uint8Array;
    try {
      appServerKey = urlBase64ToUint8Array(vapidPublicKey);
    } catch (err) {
      throw new Error('Formato da chave VITE_VAPID_PUBLIC_KEY inválido. Certifique-se de que é uma chave Base64URL válida.');
    }
    if (appServerKey.length !== 65) {
      throw new Error(`A chave VITE_VAPID_PUBLIC_KEY é inválida (tamanho decodificado: ${appServerKey.length} bytes; esperado: 65 bytes). Gere um novo par VAPID com npx web-push generate-vapid-keys.`);
    }

    // Reaproveita a inscrição existente; se ela foi criada com outra chave
    // VAPID, descarta e reinscreve (subscribe com chave diferente falharia).
    let subscription = await registration.pushManager.getSubscription();
    const existingKey = subscription?.options?.applicationServerKey;
    if (subscription && existingKey) {
      const existingBytes = new Uint8Array(existingKey as ArrayBuffer);
      const sameKey = existingBytes.length === appServerKey.length
        && existingBytes.every((byte, i) => byte === appServerKey[i]);
      if (!sameKey) {
        await subscription.unsubscribe().catch(() => {});
        subscription = null;
      }
    }
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: appServerKey
      });
    }

    const subscriptionJson = subscription.toJSON();
    const p256dh = subscriptionJson.keys?.p256dh;
    const auth = subscriptionJson.keys?.auth;
    if (!p256dh || !auth) {
      throw new Error('Não foi possível obter as chaves de criptografia da inscrição.');
    }

    // Reenvia sempre: o servidor pode ter apagado a inscrição (404/410).
    const response = await fetch('/api/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: subscription.endpoint, p256dh, auth })
    });
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || 'Erro ao enviar a inscrição para o servidor.');
    }

    return { registration, subscription };
  };

  // Na abertura: se a permissão já foi concedida, renova silenciosamente.
  // Sem permissão, nada acontece aqui — o botão continua sendo a ativação.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!('Notification' in window)) {
      setPushStatus('denied');
      setPushMessage('Não suportado');
      return;
    }
    if (Notification.permission === 'denied') {
      setPushStatus('denied');
      return;
    }
    if (Notification.permission !== 'granted') return;
    ensurePushSubscription()
      .then(() => setIsSubscribed(true))
      .catch(err => {
        // Falha silenciosa na abertura: sem erro na tela, botão segue disponível.
        console.warn('Renovação silenciosa das notificações falhou:', err);
        setIsSubscribed(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSubscribePush = async () => {
    setPushStatus('loading');
    setPushMessage('');

    try {
      if (!('Notification' in window)) {
        throw new Error('Notificações não são suportadas por este navegador.');
      }

      // 1. Request permission
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setPushStatus('denied');
        throw new Error('Permissão de notificação negada pelo usuário.');
      }

      const { registration } = await ensurePushSubscription();

      setPushStatus('success');
      setIsSubscribed(true);
      setPushMessage('Lembretes ativados com sucesso!');

      // Show a self test notification after subscribing
      try {
        new Notification('HAGENDA', {
          body: 'Notificações ativadas com sucesso! Você receberá seus lembretes aqui.',
          icon: '/icon-180.png'
        });
      } catch (e) {
        if (registration && registration.showNotification) {
          registration.showNotification('HAGENDA', {
            body: 'Notificações ativadas com sucesso! Você receberá seus lembretes aqui.',
            icon: '/icon-180.png'
          });
        }
      }

    } catch (err: any) {
      console.error('Erro ao registrar push notifications:', err);
      setPushStatus('error');
      setPushMessage(err.message || 'Erro ao registrar notificações.');
    }
  };

  // User Profile State
  const [userName, setUserName] = useState<string>('Henrique');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(() => {
    return localStorage.getItem('momentum_avatar_url');
  });

  // Contrast & Reminder Settings State
  const [isHighContrast, setIsHighContrast] = useState<boolean>(false);
  const [reminderMinutes, setReminderMinutes] = useState<number>(15);
  const [isLoadingSettings, setIsLoadingSettings] = useState<boolean>(true);
  const isSettingsInitialized = React.useRef(false);

  // Initial fetch settings from API/Database
  useEffect(() => {
    let isMounted = true;
    fetch('/api/settings')
      .then(res => res.json())
      .then(data => {
        if (!isMounted) return;
        if (data.userName) {
          setUserName(data.userName);
        }
        if (data.reminderMinutes !== undefined) {
          setReminderMinutes(Number(data.reminderMinutes) || 15);
        }
        if (data.highContrast !== undefined) {
          setIsHighContrast(data.highContrast);
          if (data.highContrast) {
            document.documentElement.classList.add('high-contrast');
          } else {
            document.documentElement.classList.remove('high-contrast');
          }
        }
        setIsLoadingSettings(false);
        isSettingsInitialized.current = true;
      })
      .catch(err => {
        console.error('Erro ao carregar configurações do servidor:', err);
        if (isMounted) {
          setIsLoadingSettings(false);
          isSettingsInitialized.current = true;
        }
      });

    return () => { isMounted = false; };
  }, []);

  // Save settings when userName, isHighContrast or reminderMinutes changes after initial load
  useEffect(() => {
    if (!isSettingsInitialized.current) return;

    if (isHighContrast) {
      document.documentElement.classList.add('high-contrast');
    } else {
      document.documentElement.classList.remove('high-contrast');
    }

    fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userName, highContrast: isHighContrast, reminderMinutes })
    }).catch(err => {
      console.error('Erro ao salvar configurações no servidor:', err);
    });
  }, [userName, isHighContrast, reminderMinutes]);

  // Avatar stays in localStorage
  useEffect(() => {
    if (avatarUrl) {
      localStorage.setItem('momentum_avatar_url', avatarUrl);
    } else {
      localStorage.removeItem('momentum_avatar_url');
    }
  }, [avatarUrl]);

  const handleAvatarUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onloadend = () => {
        setAvatarUrl(reader.result as string);
      };
      reader.readAsDataURL(file);
    }
  };

  return (
    <div className={`hagenda-app-shell relative w-full bg-app-bg flex flex-col font-sans text-text-sub ${activeTab === 'agenda' ? 'reference-agenda-shell' : ''}`}>
      {/* MAIN CONTENT AREA */}
      <main 
        style={{ paddingTop: 'calc(16px + env(safe-area-inset-top, 0px))' }}
        className="flex-1 overflow-y-auto w-full md:max-w-3xl md:mx-auto px-5 md:px-8 pb-4 relative"
      >
        {/* HEADER & SUBTLE NAV MENU BELOW BOM DIA */}
        {(activeTab === 'agenda' || activeTab === 'academia' || activeTab === 'dieta') && <header className="app-header flex flex-col gap-3 pt-3 pb-3 px-1 relative">
          <div className="flex justify-between items-start relative">
            <div className="flex flex-col">
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-bold text-[#69708A] uppercase tracking-wider font-display">
                  {activeTab === 'agenda' ? agendaNow.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }).toUpperCase() : dateDisplay}
                </span>
                
                <button 
                  onClick={checkDbStatus}
                  title={dbStatus.connected ? "Neon Conectado" : dbStatus.mode === 'loading' ? "Verificando..." : "Local (Offline)"}
                  className="inline-flex items-center justify-center p-1 rounded-md bg-[#F3F5FA] hover:bg-[#E3E8F1] transition-all cursor-pointer border border-[#E3E8F1] select-none"
                >
                  {dbStatus.connected ? (
                    <Cloud size={13} className="text-[#16A34A] fill-[#16A34A]/25" />
                  ) : dbStatus.mode === 'loading' ? (
                    <Cloud size={13} className="text-[#9AA1B8] animate-pulse" />
                  ) : (
                    <CloudOff size={13} className="text-[#69708A]" />
                  )}
                </button>
              </div>
              <h1 className="text-2xl md:text-3xl font-extrabold tracking-tight text-[#0E1730] flex items-center gap-2 mt-1 font-display">
                {activeTab === 'agenda' ? agendaGreeting : 'Bom dia'}, {userName} <span className="text-xl md:text-2xl">👋</span>
              </h1>
            </div>
          </div>

        </header>}

        <TaskSyncStatus />
        <div style={{ display: activeTab === 'agenda' ? 'block' : 'none' }} aria-hidden={activeTab !== 'agenda'}>
          <AgendaTab userName={userName} avatarUrl={avatarUrl} openNewTaskTrigger={openNewTaskTrigger} onCalendarTasksChange={setCalendarTasks} homeAction={homeAction} />
          <MarketingToday store={marketing} now={agendaNow} onOpen={() => setActiveTab('marketing')} />
        </div>
        <div style={{ display: activeTab === 'calendario' ? 'block' : 'none' }} aria-hidden={activeTab !== 'calendario'}>
        <CalendarTab tasks={calendarTasks} now={agendaNow}
          onOpenTask={(taskId, date) => { setActiveTab('agenda'); setHomeAction({ taskId, date, action: 'details' }); }}
          onToggleTask={(taskId, date) => setHomeAction({ taskId, date, action: 'toggle' })}
          onCreateTask={date => { setActiveTab('agenda'); setHomeAction({ taskId: '', date, action: 'create' }); }} />
        </div>
        {activeTab === 'marketing' && <MarketingTab store={marketing} now={agendaNow} onMenu={() => setActiveTab('mais')} onSettings={() => setIsSettingsOpen(true)} />}
        {activeTab === 'mais' && <section className="navigation-page">
          <button className="navigation-back" onClick={() => setActiveTab('agenda')}><ArrowLeft size={15} />Voltar ao Dashboard</button><p className="navigation-eyebrow">HAGENDA</p><h1>Outras áreas</h1><p className="navigation-description">Seu bem-estar e suas preferências.</p>
          <div className="more-links">
            <button onClick={() => setActiveTab('academia')}><span><Dumbbell size={21} /></span><div><strong>Academia</strong><small>Treinos e exercícios</small></div><ChevronRight size={17} /></button>
            <button onClick={() => setActiveTab('dieta')}><span><Apple size={21} /></span><div><strong>Dieta</strong><small>Alimentação e hidratação</small></div><ChevronRight size={17} /></button>
            <button onClick={() => setIsSettingsOpen(true)}><span><Settings size={21} /></span><div><strong>Configurações</strong><small>Perfil, contraste e notificações</small></div><ChevronRight size={17} /></button>
          </div>
        </section>}
        {(activeTab === 'academia' || activeTab === 'dieta') && <button className="navigation-back" onClick={() => setActiveTab('mais')}><ArrowLeft size={15} />Voltar para Mais</button>}
        {activeTab === 'academia' && <AcademiaTab userName={userName} />}
        {activeTab === 'dieta' && <DietaTab userName={userName} />}

      </main>
      <nav className="app-primary-nav" aria-label="Navegação principal">
        {([{ id: 'agenda', label: 'Dashboard', Icon: ListTodo }, { id: 'calendario', label: 'Calendário', Icon: Calendar }, { id: 'marketing', label: 'Marketing', Icon: Megaphone }, { id: 'mais', label: 'Mais', Icon: MoreHorizontal }] as const).map(({ id, label, Icon }) => {
          const selected = id === activeTab || (id === 'mais' && (activeTab === 'academia' || activeTab === 'dieta'));
          return <button key={id} aria-current={selected ? 'page' : undefined} onClick={() => setActiveTab(id)}><span><Icon size={21} strokeWidth={selected ? 2 : 1.7} /></span>{label}</button>;
        })}
      </nav>

        {/* SETTINGS MODAL */}
        <AnimatePresence>
          {isSettingsOpen && (
            <div className="absolute inset-0 z-50 flex items-center justify-center"
              style={{ paddingTop: 'calc(16px + env(safe-area-inset-top, 0px))', paddingBottom: 'calc(16px + env(safe-area-inset-bottom, 0px))', paddingLeft: 'calc(16px + env(safe-area-inset-left, 0px))', paddingRight: 'calc(16px + env(safe-area-inset-right, 0px))' }}>
              {/* Backdrop */}
              <motion.div 
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setIsSettingsOpen(false)}
                className="absolute inset-0 bg-black/50 backdrop-blur-sm"
              />
              
              {/* Modal Container */}
              <motion.div 
                initial={{ opacity: 0, scale: 0.95, y: 16 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: 16 }}
                transition={{ type: "spring", duration: 0.35, bounce: 0.15 }}
                className="bg-white w-full max-w-sm max-h-full flex flex-col rounded-[24px] shadow-2xl overflow-hidden border border-border-discreet relative z-10"
              >
                <div className="flex shrink-0 justify-between items-center p-6 border-b border-border-discreet bg-[#F3F5FA]">
                  <h2 className="text-lg font-bold text-[#0E1730] font-display tracking-tight">Configurações</h2>
                  <button 
                    onClick={() => setIsSettingsOpen(false)}
                    aria-label="Fechar configurações"
                    className="w-11 h-11 shrink-0 rounded-full bg-white flex items-center justify-center text-text-sec hover:text-text-sub transition-colors border border-border-discreet"
                  >
                    <X size={16} />
                  </button>
                </div>
                
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-6 space-y-6">
                  {new URLSearchParams(window.location.search).get('debug') === '1' && <ViewportDiagnostics />}
                  {/* Profile Picture */}
                  <div className="flex flex-col items-center gap-3">
                    <div className="relative group cursor-pointer">
                      <div className="w-24 h-24 rounded-[24px] overflow-hidden bg-[#F3F5FA] border-[2px] border-brand-primary flex items-center justify-center shadow-md">
                        {avatarUrl ? (
                          <img src={avatarUrl} alt="Profile" className="w-full h-full object-cover" />
                        ) : (
                          <div className="text-xl font-bold text-brand-primary font-display">
                            {userName.slice(0, 2).toUpperCase()}
                          </div>
                        )}
                      </div>
                      <label className="absolute inset-0 bg-black/60 rounded-[22px] flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer backdrop-blur-xs">
                        <Camera size={24} className="text-white animate-pulse" />
                        <input 
                          type="file" 
                          accept="image/*" 
                          onChange={handleAvatarUpload} 
                          className="hidden" 
                          id="settings-avatar-input"
                        />
                      </label>
                    </div>
                    <p className="text-[11px] text-text-sec font-medium">Toque para alterar a foto</p>
                  </div>

                  {/* Name Input */}
                  <div className="space-y-2">
                    <label className="text-xs text-text-sec font-semibold uppercase tracking-wider ml-1">Nome do usuário</label>
                    <input 
                      type="text" 
                      value={userName}
                      onChange={(e) => setUserName(e.target.value)}
                      className="w-full bg-[#F3F5FA] border border-border-discreet rounded-[14px] px-4 py-3.5 text-text-sub focus:outline-none focus:border-brand-primary transition-all font-semibold text-sm"
                      placeholder="Seu nome"
                    />
                  </div>

                  {/* Contrast / Theme Toggle */}
                  <div className="space-y-3 pt-2">
                    <label className="text-xs text-text-sec font-semibold uppercase tracking-wider ml-1">Estilo & Contraste</label>
                    <div className="flex items-center justify-between p-3.5 bg-[#F3F5FA] border border-border-discreet rounded-[16px] shadow-inner">
                      <div className="flex flex-col gap-0.5 pr-2">
                        <span className="text-sm font-bold text-[#0E1730]">Navy Alto Contraste</span>
                        <span className="text-[10px] text-text-sec font-medium leading-tight">Ideal para uso em ambientes externos / luz do sol</span>
                      </div>
                      <label className="relative flex items-center cursor-pointer select-none shrink-0">
                        <input 
                          type="checkbox" 
                          checked={isHighContrast}
                          onChange={() => setIsHighContrast(!isHighContrast)}
                          className="sr-only peer"
                        />
                        <div className="w-11 h-6 bg-border-discreet peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-brand-primary shadow-sm" />
                      </label>
                    </div>
                  </div>

                  {/* Push Notifications Block */}
                  <div className="space-y-3 pt-2">
                    <label className="text-xs text-text-sec font-semibold uppercase tracking-wider ml-1">Notificações Push</label>
                    <div className="p-4 bg-[#F3F5FA] border border-border-discreet rounded-[20px] shadow-inner space-y-3">
                      <div className="flex items-start gap-3">
                        <div className={`p-2 rounded-xl shrink-0 mt-0.5 ${isSubscribed ? 'bg-emerald-500/10 text-emerald-600' : 'bg-amber-500/10 text-amber-600'}`}>
                          {isSubscribed ? <BellRing size={18} /> : <Bell size={18} />}
                        </div>
                        <div className="flex flex-col gap-0.5">
                          <span className="text-sm font-bold text-[#0E1730]">Lembretes Diários</span>
                          <span className="text-[10px] text-text-sec font-medium leading-tight">
                            {isSubscribed 
                              ? 'Ativo • Você receberá notificações das suas tarefas.' 
                              : 'Receba alertas direto no seu dispositivo para não esquecer nada.'}
                          </span>
                        </div>
                      </div>

                      <button
                        onClick={handleSubscribePush}
                        disabled={pushStatus === 'loading'}
                        className={`w-full py-3 rounded-xl flex items-center justify-center gap-2 font-bold text-xs transition-all ${
                          isSubscribed 
                            ? 'bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/25 border border-emerald-500/20' 
                            : 'bg-brand-primary text-white hover:bg-brand-hover shadow-md shadow-brand-primary/10 active:scale-[0.98]'
                        }`}
                      >
                        {pushStatus === 'loading' ? (
                          <div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
                        ) : isSubscribed ? (
                          'Ativo (Atualizar Cadastro)'
                        ) : (
                          'Ativar lembretes'
                        )}
                      </button>

                      {pushMessage && (
                        <p className={`text-[10px] text-center font-semibold mt-1 ${
                          pushStatus === 'success' || isSubscribed ? 'text-emerald-600' : 'text-rose-500'
                        }`}>
                          {pushMessage}
                        </p>
                      )}

                      {/* Reminder Advance Time Selector */}
                      <div className="pt-3 border-t border-border-discreet/60 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold text-[#0E1730]">Alertas por atividade</span>
                        </div>
                        <p className="text-xs text-text-sec">Abra os detalhes da atividade para configurar antecedência, repetição e adiamento. O lembrete de água fica na aba Dieta.</p>
                      </div>
                    </div>
                  </div>
                  
                  <div className="pt-2 pb-1 text-center">
                    <p className="text-[10px] font-bold text-text-sec/50 uppercase tracking-widest">HAGENDA v2.0.0</p>
                  </div>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>
    </div>
  );
}
