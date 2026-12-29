(() => {
  const MAX_SECONDS = 300;
  const dialog = document.querySelector('#media-dialog');
  const action = document.querySelector('#media-action');
  const picker = document.querySelector('#picture');
  let player;
  let current;

  function notify(request, method, payload = {}) {
    player.SendMessage(request.target, method, JSON.stringify({ id: request.id, ...payload }));
  }

  function release(request) {
    clearTimeout(request.limit);
    request.stream?.getTracks().forEach(track => track.stop());
    if (request.context && request.context.state !== 'closed') request.context.close().catch(() => {});
  }

  function finish(request, method, payload) {
    if (current !== request) { release(request); return; }
    current = null;
    if (dialog.open) dialog.close();
    release(request);
    if (method) notify(request, method, payload);
  }

  function ask(request, title, hint, label, run) {
    if (current) finish(current);
    current = request;
    document.querySelector('#media-title').textContent = title;
    document.querySelector('#media-hint').textContent = hint;
    action.textContent = label;
    action.disabled = false;
    action.onclick = () => run(request);
    dialog.returnValue = '';
    dialog.showModal();
  }

  dialog.addEventListener('close', () => {
    if (dialog.returnValue === 'cancel' && current) finish(current, 'BrowserMediaCancelled');
  });
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (current) finish(current, 'BrowserMediaCancelled');
  });

  picker.addEventListener('change', async () => {
    const request = current;
    if (!request || request.kind !== 'image' || !picker.files.length) return;
    const file = picker.files[0];
    if (file.size > 20 * 1024 * 1024) {
      finish(request, 'BrowserMediaFailed', { message: '20 MB以内の画像を選んでください。' });
      return;
    }
    action.disabled = true;
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const scale = Math.min(1, 1440 / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext('2d');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      finish(request, 'BrowserImageReady', { data: canvas.toDataURL('image/jpeg', .92).split(',')[1] });
    } catch {
      finish(request, 'BrowserMediaFailed', { message: '画像を開けません。JPGかPNGを選んでください。' });
    } finally {
      URL.revokeObjectURL(url);
    }
  });
  picker.addEventListener('cancel', () => {
    if (current?.kind === 'image') finish(current, 'BrowserMediaCancelled');
  });

  function toBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  async function encodeVoice(request) {
    try {
      const encoded = await new Blob(request.chunks, { type: request.recorder.mimeType }).arrayBuffer();
      const decoded = await request.context.decodeAudioData(encoded);
      const rate = 16000;
      const frames = Math.min(rate * MAX_SECONDS, Math.round(decoded.duration * rate));
      if (frames < rate / 10) throw new Error('Very short clip');
      const mixer = new OfflineAudioContext(1, frames, rate);
      const source = mixer.createBufferSource();
      source.buffer = decoded;
      source.connect(mixer.destination);
      source.start();
      const pcm = (await mixer.startRendering()).getChannelData(0);
      const wave = new DataView(new ArrayBuffer(44 + pcm.length * 2));
      const tag = (offset, value) => [...value].forEach((character, index) => wave.setUint8(offset + index, character.charCodeAt(0)));
      tag(0, 'RIFF'); wave.setUint32(4, wave.byteLength - 8, true); tag(8, 'WAVE');
      tag(12, 'fmt '); wave.setUint32(16, 16, true); wave.setUint16(20, 1, true);
      wave.setUint16(22, 1, true); wave.setUint32(24, rate, true); wave.setUint32(28, rate * 2, true);
      wave.setUint16(32, 2, true); wave.setUint16(34, 16, true); tag(36, 'data');
      wave.setUint32(40, pcm.length * 2, true);
      for (let i = 0; i < pcm.length; i++) {
        wave.setInt16(44 + i * 2, Math.round(Math.min(1, Math.max(-1, pcm[i])) * 32767), true);
      }
      finish(request, 'BrowserVoiceReady', {
        seconds: Math.max(1, Math.round(pcm.length / rate)),
        data: await toBase64(new Blob([wave.buffer], { type: 'audio/wav' }))
      });
    } catch {
      finish(request, 'BrowserMediaFailed', { message: '音声を読み込めません。もう一度録音してください。' });
    }
  }

  async function record(request) {
    action.disabled = true;
    try {
      request.context = new AudioContext();
      await request.context.resume();
      request.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      if (current !== request) { release(request); return; }
      request.recorder = new MediaRecorder(request.stream);
      request.chunks = [];
      request.recorder.ondataavailable = event => {
        if (event.data.size) request.chunks.push(event.data);
      };
      request.recorder.onstop = () => {
        request.stream.getTracks().forEach(track => track.stop());
        if (current === request) encodeVoice(request);
      };
      request.recorder.onerror = () => finish(request, 'BrowserMediaFailed', { message: '録音が中断されました。もう一度お試しください。' });
      request.recorder.start();
      request.limit = setTimeout(() => window.CatchTodayBrowser.stopVoice(request.id), MAX_SECONDS * 1000);
      dialog.close();
      notify(request, 'BrowserVoiceStarted');
    } catch {
      finish(request, 'BrowserMediaFailed', { message: 'Safari の設定でマイクを許可してください。' });
    }
  }

  // Real text controls allow composition with the iOS keyboard inside the Unity layout.
  const edits = new Map();
  function layoutFields(){
    const r=document.querySelector('#game').getBoundingClientRect();
    for(const el of edits.values()){
      const f=el.field;
      Object.assign(el.style,{left:r.left+f.x*r.width+'px',top:r.top+f.y*r.height+'px',
        width:f.w*r.width+'px',height:f.h*r.height+'px',fontSize:Math.max(16,Math.min(20,f.h*r.height*.36))+'px'});
    }
  }
  window.addEventListener('resize',layoutFields);
  window.CatchTodayBrowser = {
    async check(target,key){
      const done=value=>player.SendMessage(target,'FamilyChecked',value);
      const name='catch-today-family-pin-v1';
      let saved;
      try{saved=JSON.parse(localStorage.getItem(name));if(!crypto.subtle)throw Error()}
      catch{alert('Safari でサイトへの保存を許可してください。');done('cancel');return}
      const box=document.createElement('dialog');
      box.className='family-check';box.innerHTML='<form><h1></h1><p></p><input aria-label="暗証番号" type="password" inputmode="numeric" autocomplete="off" maxlength="6" pattern="[0-9]{6}" required placeholder="数字6桁"><p role="status"></p><button type="submit" id="verify">確認</button> <button type="button">キャンセル</button></form>';
      const pin=box.querySelector('input'),hint=box.querySelector('p'),msg=box.querySelector('[role=status]'),submit=box.querySelector('#verify');
      box.querySelector('h1').textContent=saved?'保護者の確認':'保護者用の暗証番号を設定';
      hint.textContent=saved?'この端末の暗証番号を入力してください。':'保護者の方が設定してください。ログインと物語の確認に使います。この端末専用です。';
      let first='',running=false,pass=false;
      box.querySelector('[type=button]').onclick=()=>{if(!running)box.close()};
      box.oncancel=e=>{if(running)e.preventDefault()};
      box.onclose=()=>{pin.value='';first='';box.remove();done(pass?key:'cancel')};
      box.querySelector('form').onsubmit=async e=>{
        e.preventDefault();if(running)return;
        const value=pin.value;pin.value='';
        if(!saved&&!first){first=value;hint.textContent='確認のため、同じ番号をもう一度入力してください。';pin.focus();return}
        if(!saved&&first!==value){first='';msg.textContent='番号が一致しません。初めからやり直してください。';hint.textContent='6桁の暗証番号を設定してください。';pin.focus();return}
        running=submit.disabled=true;
        try{
          const block=name+'-tries',tries=JSON.parse(localStorage.getItem(block)||'{}');
          if(tries.until>Date.now()){msg.textContent='少し待ってからもう一度お試しください。';return}
          const salt=saved?new Uint8Array(saved.salt):crypto.getRandomValues(new Uint8Array(16));
          const base=await crypto.subtle.importKey('raw',new TextEncoder().encode(value),'PBKDF2',false,['deriveBits']);
          const hash=Array.from(new Uint8Array(await crypto.subtle.deriveBits({name:'PBKDF2',salt,iterations:600000,hash:'SHA-256'},base,256))).join('.');
          if(saved&&hash!==saved.hash){
            const count=(tries.count||0)+1;
            localStorage.setItem(block,JSON.stringify({count,until:count>=5?Date.now()+30000:0}));
            msg.textContent=count>=5?'30秒後にもう一度お試しください。':'暗証番号が違います。';pin.focus();return;
          }
          if(!saved)localStorage.setItem(name,JSON.stringify({salt:Array.from(salt),hash}));
          localStorage.removeItem(block);pass=true;box.close();
        }catch{msg.textContent='サイトへの保存を許可してください。'}
        finally{running=submit.disabled=false}
      };
      document.body.appendChild(box);box.showModal();pin.focus();
    },
    fields(target, fields){
      for(const [key,el] of edits)if(!fields.some(f=>f.id===key)){
        edits.delete(key);el.remove();
      }
      for(const f of fields){
        let el=edits.get(f.id);
        if(!el){
          el=document.createElement('input');el.type='text';el.autocomplete='off';el.spellcheck=false;
          el.enterKeyHint='done';el.className='garden-input';el.setAttribute('aria-label',f.label);
          if(f.limit>0)el.maxLength=f.limit;
          if(f.label==='ペアリングコード'){el.inputMode='numeric';el.placeholder='12桁のコード'}
          if(f.label==='物語の素材')el.placeholder='物語に入れたいこと';
          const send=()=>{if(edits.has(f.id))player?.SendMessage(target,'GardenTyped',JSON.stringify({id:f.id,value:el.value}))};
          el.addEventListener('input',e=>{if(!e.isComposing)send()});
          el.addEventListener('compositionend',send);
          el.addEventListener('blur',send);
          el.addEventListener('focus',()=>el.select());
          el.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();el.blur()}});
          edits.set(f.id,el);document.body.appendChild(el);
        }
        el.field=f;
        if(document.activeElement!==el&&el.value!==f.value)el.value=f.value;
      }
      layoutFields();
    },
    connect(instance) { player = instance; },
    storageFailed(target) { if (target) player?.SendMessage(target, 'BrowserStorageFailed'); },
    pickImage(target, id) {
      ask({ target, id, kind: 'image' }, '植物の絵をえらぶ', '写真をえらぶか、カメラで撮ってね。', '写真・カメラ', () => {
        picker.value = '';
        picker.click();
      });
    },
    startVoice(target, id) {
      const request = { target, id, kind: 'voice' };
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder || !window.AudioContext) {
        notify(request, 'BrowserMediaFailed', { message: 'マイクを使える環境で開いてください。' });
        return;
      }
      ask(request, '録音する', 'Safari からマイクの許可を求められることがあります。', 'マイクを使って録音', record);
    },
    stopVoice(id) {
      if (current?.id === id && current.recorder?.state === 'recording') current.recorder.stop();
    },
    cancel(id) {
      if (current?.id === id) finish(current);
    }
  };
})();

// Rear camera stays local. Invalidate pending permissions when the import view closes.
window.PaperFeed = (() => {
  let state;
  function stop() {
    const old = state;
    state = null;
    if (!old) return;
    old.stream?.getTracks().forEach(t => t.stop());
    old.video.pause();
    old.video.srcObject = null;
    old.video.remove();
  }
  async function start() {
    stop();
    const video = document.createElement('video');
    video.muted = video.playsInline = video.autoplay = true;
    video.setAttribute('playsinline', '');
    video.style.cssText = 'position:fixed;bottom:0;left:0;width:1px;height:1px;pointer-events:none;opacity:.01';
    document.body.append(video);
    const s = state = {video, canvas:document.createElement('canvas')};
    try {
      const stream = await navigator.mediaDevices.getUserMedia({audio:false,video:{
        facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:960}
      }});
      if (state !== s) { stream.getTracks().forEach(t=>t.stop());return; }
      s.stream = stream;
      video.srcObject = stream;
      stream.getVideoTracks()[0].onended=()=>{s.failed=true;};
      await video.play();
    } catch (e) { s.failed = true; }
  }
  function read(heap, ptr, n, sx=1, sy=1) {
    const s = state;
    if (!s || s.failed) return -1;
    const v = s.video, w = v.videoWidth, h = v.videoHeight, side = Math.min(w*sx,h*sy);
    if (v.readyState < 2 || !side) return 0;
    try {
      if (!s.ctx) {
        s.canvas.width = s.canvas.height = n;
        s.ctx = s.canvas.getContext('2d',{willReadFrequently:true});
        s.ctx.setTransform(1,0,0,-1,0,n);
      }
      s.ctx.drawImage(v,(w-side)/2,(h-side)/2,side,side,0,0,n,n);
      heap.set(s.ctx.getImageData(0,0,n,n).data,ptr);
      return 1;
    } catch(e) { return -1; }
  }
  document.addEventListener('visibilitychange',()=>{ if (document.hidden) stop(); });
  addEventListener('pagehide',stop);
  function portrait(heap,ptr,width,height,sx,sy) {
    const s=state;if(!s||!s.video.videoWidth)return;
    if(!s.full){
      const c=document.createElement('canvas');c.width=width;c.height=height;
      s.full=c.getContext('2d',{willReadFrequently:true});s.full.setTransform(1,0,0,-1,0,height);
    }
    // The same centred square is used in read(). Fit the live sensor to the
    // whole viewport, clipping excess at the sides instead of repeating edges.
    const v=s.video,w=v.videoWidth,h=v.videoHeight,side=Math.min(w*sx,h*sy);
    const cropW=Math.min(w,side/sx),cropH=Math.min(h,side/sy);
    const ctx=s.full;
    ctx.drawImage(v,(w-cropW)/2,(h-cropH)/2,cropW,cropH,0,0,width,height);
    heap.set(ctx.getImageData(0,0,width,height).data,ptr);
  }
  return {start,read,stop,portrait};
})();
