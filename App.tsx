
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Book, Voice } from './types';
import { generateSpeech, decode, decodeAudioData } from './geminiService';
import { GoogleGenAI, LiveServerMessage, Modality } from '@google/genai';
import * as pdfjsLib from 'pdfjs-dist';
import * as mammoth from 'mammoth';
import { 
  Library, 
  Play, 
  Pause, 
  ChevronLeft, 
  Plus, 
  Volume2, 
  BookOpen,
  X,
  Languages,
  RefreshCw,
  FileUp,
  Info,
  Trash2,
  Key,
  ArrowUp,
  ArrowDown,
  ChevronRight,
  Monitor,
  Zap,
  Gauge,
  AlertTriangle,
  Eye,
  EyeOff,
  ExternalLink,
  LogOut
} from 'lucide-react';

// --- Utilitários de Codificação/Decodificação ---
function encode(bytes: Uint8Array) {
  let binary = '';
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

// PDF.js Worker
pdfjsLib.GlobalWorkerOptions.workerSrc = `https://esm.sh/pdfjs-dist@4.10.38/build/pdf.worker.mjs`;

const DB_NAME = 'EasyReadingDB';
const STORE_NAME = 'books';

const initDB = (): Promise<IDBDatabase> => {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
};

const saveBooksToDB = async (books: Book[]) => {
  const db = await initDB();
  const tx = db.transaction(STORE_NAME, 'readwrite');
  const store = tx.objectStore(STORE_NAME);
  await store.clear();
  for (const book of books) {
    await store.add(book);
  }
};

const getBooksFromDB = async (): Promise<Book[]> => {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const request = store.getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
};

const App: React.FC = () => {
  const [apiKey, setApiKey] = useState<string>(localStorage.getItem('gemini_api_key') || '');
  const [isAuthenticated, setIsAuthenticated] = useState(!!apiKey);
  const [showPassword, setShowPassword] = useState(false);
  const [books, setBooks] = useState<Book[]>([]);
  const [view, setView] = useState<'library' | 'reader'>('library');
  const [selectedBook, setSelectedBook] = useState<Book | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [selectedVoice, setSelectedVoice] = useState<Voice>(Voice.Kore);
  const [speed, setSpeed] = useState(1.0);
  const [isLoading, setIsLoading] = useState(false);
  const [isProcessingFile, setIsProcessingFile] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  
  // Estado para Confirmação de Exclusão
  const [bookToDelete, setBookToDelete] = useState<string | null>(null);
  
  // Estados para Leitura de Tela (Live API)
  const [isScreenReading, setIsScreenReading] = useState(false);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const frameIntervalRef = useRef<number | null>(null);
  const liveSessionRef = useRef<any>(null);
  const nextStartTimeRef = useRef(0);
  const sourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());

  const fileInputRef = useRef<HTMLInputElement>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioSourceRef = useRef<AudioBufferSourceNode | null>(null);

  useEffect(() => {
    if (isAuthenticated) {
      getBooksFromDB().then(savedBooks => {
        if (savedBooks && savedBooks.length > 0) setBooks(savedBooks);
      });
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (isAuthenticated && books.length >= 0) saveBooksToDB(books);
  }, [books, isAuthenticated]);

  const handleLogin = (e: React.FormEvent) => {
    e.preventDefault();
    if (apiKey.trim().length > 20) {
      localStorage.setItem('gemini_api_key', apiKey);
      setIsAuthenticated(true);
    } else {
      alert("Por favor, insira uma chave API válida.");
    }
  };

  const stopAudio = useCallback(() => {
    if (audioSourceRef.current) {
      try { audioSourceRef.current.stop(); } catch (e) {}
      audioSourceRef.current = null;
    }
    // Parar Live API se estiver ativa
    if (isScreenReading) {
      stopScreenReading();
    }
    setIsPlaying(false);
  }, [isScreenReading]);

  // --- Lógica de Leitura de Tela (Live API) ---
  const startScreenReading = async () => {
    try {
      setIsLoading(true);
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      screenStreamRef.current = stream;

      const ai = new GoogleGenAI({ apiKey });
      const outCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
      audioContextRef.current = outCtx;

      const sessionPromise = ai.live.connect({
        model: 'gemini-2.5-flash-native-audio-preview-12-2025',
        callbacks: {
          onopen: () => {
            setIsScreenReading(true);
            setIsPlaying(true);
            setIsLoading(false);
            
            // Iniciar captura de frames
            const video = document.createElement('video');
            video.srcObject = stream;
            video.play();

            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');

            frameIntervalRef.current = window.setInterval(() => {
              if (ctx && video.readyState >= 2) {
                canvas.width = 640;
                canvas.height = 360;
                ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                const base64Data = canvas.toDataURL('image/jpeg', 0.6).split(',')[1];
                sessionPromise.then(session => {
                  session.sendRealtimeInput({ media: { data: base64Data, mimeType: 'image/jpeg' } });
                });
              }
            }, 3000); // Frame a cada 3 segundos para ler o conteúdo
          },
          onmessage: async (message: LiveServerMessage) => {
            const base64Audio = message.serverContent?.modelTurn?.parts[0]?.inlineData?.data;
            if (base64Audio) {
              nextStartTimeRef.current = Math.max(nextStartTimeRef.current, outCtx.currentTime);
              const audioBuffer = await decodeAudioData(decode(base64Audio), outCtx, 24000, 1);
              const source = outCtx.createBufferSource();
              source.buffer = audioBuffer;
              source.playbackRate.value = speed;
              source.connect(outCtx.destination);
              source.start(nextStartTimeRef.current);
              nextStartTimeRef.current += (audioBuffer.duration / speed);
              sourcesRef.current.add(source);
              source.onended = () => sourcesRef.current.delete(source);
            }
          },
          onclose: () => stopScreenReading(),
          onerror: (e) => { console.error(e); stopScreenReading(); }
        },
        config: {
          responseModalities: [Modality.AUDIO],
          systemInstruction: 'Você é um narrador profissional. Eu enviarei imagens da minha tela (como Kindle ou livros). Identifique o texto e leia-o em voz alta em português de forma fluida. Se o texto for o mesmo da imagem anterior, não repita. Ignore elementos de interface, foque apenas no conteúdo do livro.',
        }
      });

      liveSessionRef.current = await sessionPromise;
      stream.getVideoTracks()[0].onended = () => stopScreenReading();

    } catch (err) {
      console.error(err);
      setIsLoading(false);
      alert("Não foi possível iniciar a captura de tela.");
    }
  };

  const stopScreenReading = () => {
    setIsScreenReading(false);
    setIsPlaying(false);
    if (frameIntervalRef.current) clearInterval(frameIntervalRef.current);
    if (screenStreamRef.current) screenStreamRef.current.getTracks().forEach(t => t.stop());
    sourcesRef.current.forEach(s => { try { s.stop(); } catch(e){} });
    sourcesRef.current.clear();
    nextStartTimeRef.current = 0;
  };

  const handlePlay = async () => {
    if (isPlaying) {
      stopAudio();
      return;
    }
    if (!selectedBook) return;

    try {
      setIsLoading(true);
      const contentToRead = selectedBook.content.slice(0, 2500);
      const base64Audio = await generateSpeech(contentToRead, selectedVoice, apiKey);
      
      if (!audioContextRef.current) {
        audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
      }

      const decodedBytes = decode(base64Audio);
      const audioBuffer = await decodeAudioData(decodedBytes, audioContextRef.current, 24000, 1);

      const source = audioContextRef.current.createBufferSource();
      source.buffer = audioBuffer;
      source.playbackRate.value = speed; // Aplicar velocidade
      source.connect(audioContextRef.current.destination);
      source.onended = () => setIsPlaying(false);
      
      audioSourceRef.current = source;
      source.start(0);
      setIsPlaying(true);
    } catch (error) {
      console.error(error);
      alert("Erro na narração.");
    } finally {
      setIsLoading(false);
    }
  };

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setIsProcessingFile(true);
    try {
      let text = "";
      let cover = `https://picsum.photos/seed/${file.name}/400/600`;
      if (file.type === "application/pdf") {
        const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
        const page = await pdf.getPage(1);
        const viewport = page.getViewport({ scale: 0.5 });
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        canvas.height = viewport.height;
        canvas.width = viewport.width;
        await page.render({ canvasContext: context!, viewport }).promise;
        cover = canvas.toDataURL('image/jpeg', 0.8);
        for (let i = 1; i <= Math.min(pdf.numPages, 100); i++) {
          const p = await pdf.getPage(i);
          const content = await p.getTextContent();
          text += content.items.map((item: any) => item.str).join(" ") + "\n\n";
        }
      } else if (file.type.includes('word') || file.name.endsWith('.docx')) {
        const result = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
        text = result.value;
      } else {
        text = await file.text();
      }
      const newBook: Book = {
        id: Date.now().toString(),
        title: file.name.replace(/\.[^/.]+$/, ""),
        author: 'Upload Local',
        cover, content: text, progress: 0, source: 'local'
      };
      setBooks(prev => [newBook, ...prev]);
      setIsModalOpen(false);
    } catch (e) {
      alert("Erro ao processar arquivo.");
    } finally {
      setIsProcessingFile(false);
    }
  };

  const confirmDelete = () => {
    if (bookToDelete) {
      setBooks(prev => prev.filter(b => b.id !== bookToDelete));
      setBookToDelete(null);
    }
  };

  const Footer = () => (
    <footer className="py-10 px-6 flex flex-col items-center gap-4 z-50">
      <span className="text-[9px] font-black uppercase tracking-[0.4em] text-white/20">Desenvolvido por</span>
      <a href="https://www.easybyzcreator.com" target="_blank" rel="noopener noreferrer" className="group flex flex-col items-center">
        <img 
          src="https://i.ibb.co/Xf0T4snH/patitour-2026-01-27-T112542-860.png" 
          alt="Easy Byz" 
          className="w-24 grayscale opacity-40 group-hover:grayscale-0 group-hover:opacity-100 transition-all duration-700" 
        />
      </a>
    </footer>
  );

  if (!isAuthenticated) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-between bg-[#0A1E29] p-6 text-white relative overflow-hidden">
        <div className="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] brand-gradient blur-[120px] opacity-20 rounded-full" />
        
        <div className="w-full max-w-md z-10 space-y-12 animate-in fade-in zoom-in duration-700 flex-1 flex flex-col justify-center">
          <div className="text-center space-y-6">
            <div className="w-24 h-24 brand-gradient rounded-[2.5rem] flex items-center justify-center mx-auto shadow-2xl shadow-[#00E6A8]/20 animate-bounce-slow">
              <BookOpen size={48} className="text-[#0A1E29]" />
            </div>
            <div className="space-y-2">
              <h1 className="text-4xl font-black tracking-tighter text-white">EASY READING</h1>
              <p className="text-white/40 font-medium tracking-wide">Seu hub de leitura imersiva com IA</p>
            </div>
          </div>

          <form onSubmit={handleLogin} className="space-y-8">
            <div className="space-y-4">
              <div className="relative group">
                <div className="absolute inset-y-0 left-5 flex items-center text-white/20 group-focus-within:text-[#00E6A8] transition-colors">
                  <Key size={20} />
                </div>
                <input 
                  type={showPassword ? "text" : "password"} 
                  placeholder="Insira sua Gemini API Key" 
                  className="w-full bg-white/5 border border-white/10 rounded-2xl py-5 pl-14 pr-14 text-white focus:outline-none focus:ring-2 focus:ring-[#00E6A8]/50 transition-all placeholder:text-white/20" 
                  value={apiKey} 
                  onChange={(e) => setApiKey(e.target.value)} 
                  required 
                />
                <button 
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute inset-y-0 right-5 flex items-center text-white/20 hover:text-white transition-colors"
                >
                  {showPassword ? <EyeOff size={20} /> : <Eye size={20} />}
                </button>
              </div>

              <button 
                type="submit" 
                className="w-full brand-gradient text-[#0A1E29] font-black py-5 rounded-2xl shadow-xl shadow-[#00E6A8]/20 hover:scale-[1.02] active:scale-95 transition-all flex items-center justify-center gap-3"
              >
                ACESSAR BIBLIOTECA <ChevronRight size={20} />
              </button>

              <div className="text-center">
                <a 
                  href="https://aistudio.google.com/app/apikey" 
                  target="_blank" 
                  rel="noopener noreferrer"
                  className="text-xs font-bold text-white/30 hover:text-[#00CFFF] transition-colors flex items-center justify-center gap-2"
                >
                  Não tem uma chave API? Pegue a sua gratuitamente aqui <ExternalLink size={12} />
                </a>
              </div>
            </div>
          </form>
        </div>

        <Footer />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col max-w-2xl mx-auto bg-[#0A1E29] shadow-2xl relative border-x border-white/5 overflow-hidden">
      
      <header className="p-5 border-b border-white/5 flex flex-col gap-4 sticky top-0 bg-[#0A1E29]/95 backdrop-blur-xl z-[60]">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            {view === 'reader' && (
              <button onClick={() => { setView('library'); stopAudio(); }} className="p-2 hover:bg-white/5 rounded-full text-white/60 hover:text-white transition-colors">
                <ChevronLeft size={24} />
              </button>
            )}
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 brand-gradient rounded-xl flex items-center justify-center shadow-lg shadow-[#00E6A8]/10">
                <BookOpen size={20} className="text-[#0A1E29]" />
              </div>
              <h1 className="text-xl font-black tracking-tighter text-white uppercase">
                Easy Reading
              </h1>
            </div>
          </div>
          <div className="flex gap-2">
            {view === 'library' && (
              <>
                <button 
                  onClick={isScreenReading ? stopScreenReading : startScreenReading} 
                  className={`flex items-center gap-2 px-4 py-2 rounded-xl transition-all font-bold text-xs ${isScreenReading ? 'bg-red-500/20 text-red-400 border border-red-500/30' : 'bg-[#00E6A8]/10 text-[#00E6A8] border border-[#00E6A8]/20 hover:bg-[#00E6A8]/20'}`}
                >
                  {isScreenReading ? <X size={16}/> : <Monitor size={16}/>}
                  {isScreenReading ? 'PARAR TELA' : 'LER TELA'}
                </button>
                <button onClick={() => setIsModalOpen(true)} className="p-2 bg-white/5 hover:bg-white/10 rounded-xl transition-colors text-[#00CFFF]">
                  <Plus size={22} />
                </button>
              </>
            )}
            <button 
              onClick={() => { if(confirm("Deseja mesmo sair do painel?")) { localStorage.removeItem('gemini_api_key'); setIsAuthenticated(false); stopAudio(); }}} 
              className="flex items-center gap-2 px-3 py-2 bg-white/5 hover:bg-red-500/10 rounded-xl transition-all text-white/40 hover:text-red-400 border border-transparent hover:border-red-500/20"
            >
               <LogOut size={18} />
               <span className="text-[10px] font-black uppercase tracking-widest hidden sm:inline">Sair</span>
            </button>
          </div>
        </div>

        {view === 'reader' && (
          <div className="flex flex-wrap items-center justify-between py-2 border-t border-white/5 animate-in slide-in-from-top duration-500 gap-4">
            <div className="flex items-center gap-4">
              <div className="flex flex-col">
                <span className="text-[8px] font-black text-white/30 uppercase tracking-[0.2em]">Voz</span>
                <select className="text-xs bg-transparent border-none text-white font-bold p-0 outline-none" value={selectedVoice} onChange={(e) => { setSelectedVoice(e.target.value as Voice); stopAudio(); }}>
                  {Object.values(Voice).map(v => <option key={v} className="bg-[#0A1E29]" value={v}>{v} HD</option>)}
                </select>
              </div>
              <div className="w-px h-6 bg-white/10 mx-2" />
              <div className="flex flex-col">
                <span className="text-[8px] font-black text-white/30 uppercase tracking-[0.2em]">Velocidade</span>
                <div className="flex items-center gap-2">
                  <Gauge size={12} className="text-[#00CFFF]" />
                  <select className="text-xs bg-transparent border-none text-white font-bold p-0 outline-none" value={speed} onChange={(e) => { setSpeed(parseFloat(e.target.value)); stopAudio(); }}>
                    <option className="bg-[#0A1E29]" value="0.75">0.75x</option>
                    <option className="bg-[#0A1E29]" value="1.0">1.0x</option>
                    <option className="bg-[#0A1E29]" value="1.25">1.25x</option>
                    <option className="bg-[#0A1E29]" value="1.5">1.5x</option>
                    <option className="bg-[#0A1E29]" value="2.0">2.0x</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <button onClick={handlePlay} disabled={isLoading} className={`w-12 h-12 rounded-xl flex items-center justify-center shadow-xl transition-all active:scale-95 ${isLoading ? 'bg-white/5' : 'brand-gradient hover:scale-105'}`}>
                {isLoading ? <RefreshCw size={20} className="text-[#0A1E29] animate-spin" /> : isPlaying ? <Pause size={24} className="text-[#0A1E29] fill-current" /> : <Play size={24} className="text-[#0A1E29] ml-1 fill-current" />}
              </button>
            </div>
          </div>
        )}
      </header>

      <main className="flex-1 overflow-y-auto custom-scrollbar relative">
        {view === 'library' ? (
          <div className="p-6">
            <div className="flex items-center justify-between mb-8">
              <div className="flex items-center gap-2">
                <Library size={16} className="text-white/20" />
                <h2 className="text-[10px] font-black uppercase tracking-[0.3em] text-white/30">Minha Estante</h2>
              </div>
              {isScreenReading && (
                <div className="flex items-center gap-2 px-3 py-1 bg-red-500/20 text-red-400 rounded-full animate-pulse">
                  <Zap size={10} />
                  <span className="text-[9px] font-bold">LENDO TELA ATIVA</span>
                </div>
              )}
            </div>
            
            <div className="grid grid-cols-2 gap-8 pb-32">
              {books.map((book) => (
                <div key={book.id} className="cursor-pointer group relative">
                  <div className="absolute top-2 right-2 z-20 flex flex-col gap-2 opacity-0 group-hover:opacity-100 transition-all">
                    <button onClick={(e) => { e.stopPropagation(); setBookToDelete(book.id); }} className="bg-red-500/90 text-white p-2.5 rounded-xl shadow-xl hover:bg-red-600 transition-transform hover:scale-110 active:scale-95"><Trash2 size={14} /></button>
                  </div>
                  <div onClick={() => { setSelectedBook(book); setView('reader'); }} className="relative aspect-[3/4] overflow-hidden rounded-2xl shadow-2xl transition-all duration-500 group-hover:-translate-y-2 ring-1 ring-white/10 group-hover:ring-[#00E6A8]/30">
                    <img src={book.cover} alt={book.title} className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-110" />
                    <div className="absolute inset-0 bg-gradient-to-t from-[#0A1E29] to-transparent opacity-80" />
                    <div className="absolute bottom-4 left-4 right-4">
                      <h3 className="font-bold text-sm text-white line-clamp-2 leading-tight">{book.title}</h3>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="p-8 max-w-prose mx-auto pb-48">
            <h2 className="text-4xl font-bold serif mt-8 mb-4 text-white leading-tight">{selectedBook?.title}</h2>
            <div className="serif text-xl leading-relaxed text-white/80 space-y-10 text-justify">
              {selectedBook?.content.split('\n').filter(p => p.trim().length > 3).map((para, i) => (
                <p key={i} className="hover:text-white transition-colors duration-500">{para}</p>
              ))}
            </div>
          </div>
        )}
      </main>

      {/* BOTÃO FLUTUANTE PLAY/PAUSE (Estilo WhatsApp/Atendimento) */}
      <div className="fixed bottom-32 right-6 z-[80]">
        <button 
          onClick={isScreenReading ? stopScreenReading : handlePlay}
          disabled={isLoading && !isScreenReading}
          className={`w-16 h-16 rounded-full flex items-center justify-center shadow-[0_10px_40px_rgba(0,0,0,0.5)] transition-all active:scale-90 brand-gradient ring-4 ring-[#0A1E29] hover:scale-110 group`}
        >
          {isLoading ? (
            <RefreshCw size={28} className="text-[#0A1E29] animate-spin" />
          ) : isPlaying ? (
            <Pause size={32} className="text-[#0A1E29] fill-current" />
          ) : (
            <Play size={32} className="text-[#0A1E29] ml-1 fill-current" />
          )}
          {/* Badge Indicador de Tela */}
          {isScreenReading && (
            <div className="absolute -top-1 -right-1 w-5 h-5 bg-red-500 rounded-full border-2 border-[#0A1E29] animate-pulse" />
          )}
        </button>
      </div>

      <Footer />

      {/* MODAL DE IMPORTAÇÃO */}
      {isModalOpen && (
        <div className="fixed inset-0 bg-black/80 z-[100] flex items-center justify-center p-6 backdrop-blur-xl animate-in fade-in duration-300">
          <div className="bg-[#0A1E29] rounded-[3rem] w-full max-w-md overflow-hidden border border-white/10 shadow-2xl animate-in zoom-in-95 duration-300">
            <div className="p-8 border-b border-white/5 flex justify-between items-center bg-white/[0.02]">
              <h3 className="font-black text-white uppercase tracking-widest text-xs">Adicionar Conteúdo</h3>
              <button onClick={() => setIsModalOpen(false)} className="p-2 hover:bg-white/10 rounded-2xl text-white/40"><X size={20}/></button>
            </div>
            <div className="p-10 space-y-8 text-center">
              {isProcessingFile ? (
                <div className="py-20 flex flex-col items-center gap-4">
                  <RefreshCw size={48} className="text-[#00E6A8] animate-spin" />
                  <p className="font-black brand-text-gradient">Lendo páginas...</p>
                </div>
              ) : (
                <div onClick={() => fileInputRef.current?.click()} className="group border-2 border-dashed border-white/10 rounded-[2.5rem] p-16 hover:border-[#00E6A8]/50 cursor-pointer transition-all">
                  <FileUp size={64} className="text-white/10 group-hover:text-[#00E6A8] mx-auto mb-6" />
                  <p className="text-sm font-black text-white uppercase tracking-widest">Selecionar Arquivo</p>
                  <input type="file" ref={fileInputRef} className="hidden" accept=".pdf,.txt,.docx" onChange={handleFileUpload} />
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL DE CONFIRMAÇÃO DE EXCLUSÃO */}
      {bookToDelete && (
        <div className="fixed inset-0 bg-black/90 z-[200] flex items-center justify-center p-6 backdrop-blur-md animate-in fade-in duration-300">
          <div className="bg-[#0A1E29] rounded-[2.5rem] w-full max-w-sm overflow-hidden border border-white/10 shadow-2xl p-8 space-y-8 animate-in zoom-in-95 duration-300">
            <div className="text-center space-y-4">
              <div className="w-16 h-16 bg-red-500/10 rounded-2xl flex items-center justify-center mx-auto">
                <AlertTriangle size={32} className="text-red-500" />
              </div>
              <h3 className="text-xl font-bold text-white">Excluir Livro?</h3>
              <p className="text-white/40 text-sm leading-relaxed">
                Você tem certeza que deseja remover este arquivo da sua estante? Esta ação não pode ser desfeita.
              </p>
            </div>
            <div className="flex flex-col gap-3">
              <button 
                onClick={confirmDelete}
                className="w-full bg-red-500 hover:bg-red-600 text-white font-black py-4 rounded-2xl transition-all active:scale-95"
              >
                SIM, EXCLUIR
              </button>
              <button 
                onClick={() => setBookToDelete(null)}
                className="w-full bg-white/5 hover:bg-white/10 text-white font-black py-4 rounded-2xl transition-all active:scale-95"
              >
                CANCELAR
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default App;
