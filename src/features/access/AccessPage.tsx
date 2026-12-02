import {loadOperations} from '../../app/loadOperations';
import {useAuth} from '../auth/AuthProvider';
import {recoveryReturn} from '../auth/recoveryReturn';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, UserPlus, ArrowRight, Mail, UserRound, Info } from 'lucide-react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { paths, normalizePathname } from '../../app/routes';
import { supabase, callbackUrl, authError } from '../auth/browser';
import { AccessShell } from './AccessShell';
import { PasswordField } from './PasswordField';
import { portalLogin, PortalAccessError } from '../auth/portalLogin';
import {registrationAcceptance} from '../../../shared/registrationAcceptance';
import {RegistrationAcceptance, type RegistrationAcceptances} from './RegistrationAcceptance';
import {loadingCoordinator} from '../../ui/loadingCoordinator';
export default function AccessPage() {
  const location = useLocation();
  const auth=useAuth();
  const pathname = normalizePathname(location.pathname);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const signup = pathname === paths.signup;
  const recovery = pathname === paths.recovery;
  const team = pathname === paths.team || (recovery && params.get('area') !== 'client');
  useEffect(()=>{if(!signup&&!recovery)void loadOperations().catch(()=>{});},[signup,recovery]);
  const loginAttempt = useRef<AbortController | null>(null);
  useEffect(() => () => loginAttempt.current?.abort(), []);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null);
  const [accepted,setAccepted]=useState<RegistrationAcceptances>({terms:false,cookies:false,privacy:false});
  const allAccepted=accepted.terms&&accepted.cookies&&accepted.privacy;
  const title = signup ? 'Crie sua conta' : recovery ? 'Esqueceu sua senha?' : team ? 'Área da Equipe' : 'Área do Cliente';
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!supabase || busy) return;
    const values = new FormData(event.currentTarget);
    if(signup&&(!allAccepted||['terms','cookies','privacy'].some(key=>values.get(`accept_${key}`)!=='on'))){setFeedback({text:'Confirme os três aceites antes de definir a senha e criar sua conta.',error:true});return;}
    const email = String(values.get('email')).trim();
    const password = String(values.get('password') ?? '');
    setBusy(true); setFeedback(null);
    try {
      if (recovery) {
        await loadingCoordinator.track('auth', async () => {
          const { error } = await supabase!.auth.resetPasswordForEmail(email, { redirectTo: callbackUrl(team ? 'team' : 'client') });
          if (error) throw error;
        }, 'Enviando instruções...');
        setFeedback({ text: 'Se houver uma conta para este e-mail, você receberá as instruções. Abra o link neste mesmo navegador.', error: false });
      } else if (signup) {
        await loadingCoordinator.track('auth', async () => {
          const { error } = await supabase!.auth.signUp({ email, password, options: { emailRedirectTo: callbackUrl(), data: { display_name: String(values.get('name')).trim(),jn_client_acceptance:registrationAcceptance } } });
          if (error) throw error;
        }, 'Criando sua conta...');
        setFeedback({ text: 'Confira seu e-mail para confirmar o cadastro. Abra o link neste mesmo navegador. Se já tem conta, entre ou recupere sua senha.', error: false });
      } else {
        const controller = new AbortController();
        loginAttempt.current = controller;
        const destination = await portalLogin(email, password, team, params.get('invite'), controller.signal);
        if (!controller.signal.aborted) navigate(destination, { replace: true });
      }
    } catch (error) { if (!loginAttempt.current?.signal.aborted) setFeedback({ text: error instanceof PortalAccessError ? error.message : authError(error), error: true }); }
    finally { setBusy(false); }
  }
  return <AccessShell title={title} description={signup ? 'Cadastre seu acesso de cliente.' : recovery ? 'Recupere o acesso à sua conta.' : 'Acesse seu ambiente no Escritório JN.'}>
    {!supabase && <div className="preparation-note" role="status"><div className="preparation-note-head"><Info size={15} aria-hidden="true" /><strong>Acesso indisponível</strong></div><p>Configuração pendente pelo escritório.</p></div>}
    {location.state?.sessionExpired && !feedback && <p className="form-feedback error" role="alert">Sua sessão expirou. Entre novamente para continuar.</p>}
    {location.state?.passwordUpdated && !feedback && <p className="form-feedback" role="status">Senha atualizada. Entre com sua nova senha.</p>}
    {feedback && <p className={`form-feedback ${feedback.error ? 'error' : ''}`} role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
    <form onSubmit={submit} aria-busy={busy}><fieldset disabled={busy}>
      {signup && <div className="form-field"><label htmlFor="name">Nome</label><div className="input-wrap"><UserRound size={18} aria-hidden="true" /><input id="name" name="name" autoComplete="name" required minLength={2} maxLength={100} placeholder="Como podemos chamar você?" /></div></div>}
      <label htmlFor="email">E-mail</label><div className="input-wrap"><Mail size={18} aria-hidden="true" /><input id="email" name="email" type="email" autoComplete="email" maxLength={254} required placeholder="seuemail@exemplo.com" /></div>
      {signup&&<RegistrationAcceptance accepted={accepted} onChange={(key,checked)=>setAccepted(current=>({...current,[key]:checked}))}/>}
      {!recovery && <><div className="password-label"><label htmlFor="password">Senha</label>{!signup && <Link to={`${paths.recovery}?area=${team ? 'team' : 'client'}`}>Esqueci minha senha</Link>}</div><PasswordField fresh={signup} disabled={signup&&!allAccepted} /></>}
      <button className="primary-button" type="submit" disabled={!supabase || busy || signup&&!allAccepted}>{signup ? 'Criar conta de cliente' : recovery ? 'Enviar instruções' : `Entrar na área ${team ? 'da equipe' : 'do cliente'}`}<ArrowRight size={18} aria-hidden="true" /></button>
    </fieldset></form>
    {recovery || signup ? <Link className="return-login" to={recovery?recoveryReturn(auth.status,auth.contexts.map(c=>c.role_code),team?'team':'client'):paths.client}><ArrowLeft size={17} aria-hidden="true" />{recovery?'Voltar':'Voltar para entrar'}</Link> : team ? <p className="access-help">O acesso da equipe é gerenciado pelo escritório.</p> : <Link className="return-login" to={paths.signup}><UserPlus size={17} aria-hidden="true" />Ainda não tem conta? Cadastre-se</Link>}
  </AccessShell>;
}
