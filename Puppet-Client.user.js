// ==UserScript==
// @name         Puppet Client
// @namespace    https://github.com/AliciaxxBC/Puppet-Client
// @description  One shared Bondage Club client for Puppeteer/Puppet features.
// @version      0.1.0
// @include      /^https:\/\/(?:[a-z0-9-]+\.)*(?:bondageprojects\.elementfx\.com|bondage-europe\.com|bondageeurope\.com|bondageprojects\.com|bondage-asia\.com)(?:\/.*)?$/
// @exclude      *://*/changelog.html*
// @run-at       document-end
// @inject-into  page
// @author       AliciaxxBC
// @noframes
// @grant        none
// @homepageURL  https://github.com/AliciaxxBC/Puppet-Client
// @downloadURL  https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/reform/Puppet-Client.user.js
// @updateURL    https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/reform/Puppet-Client.user.js
// @require      https://cdn.jsdelivr.net/npm/bondage-club-mod-sdk@1.2.0/dist/bcmodsdk.js
// ==/UserScript==


(() => {
  "use strict";
  const ROOT=window;
  const PREFIX="[Puppet Client Loader]";
  const REPOSITORY="AliciaxxBC/Puppet-Client";
  const CHANNEL="reform";
  const API_URL="https://api.github.com/repos/"+REPOSITORY+"/git/ref/heads/"+CHANNEL;
  const RAW_BASE="https://raw.githubusercontent.com/"+REPOSITORY;
  const BOOTSTRAP_KEY="__PUPPET_CLIENT_REMOTE_LOADER__";
  const SOURCES=[{"path":"Core/Mod-SDK.js"},{"path":"Core/Storage.js"},{"path":"Core/Puppeteer-Core.js"},{"path":"Core/Puppet-Core.js"},{"path":"Core/Transport.js"},{"path":"Core/Bond-Engine.js"},{"path":"UI/Bond-Dialogs.js"},{"path":"Core/Session.js"},{"path":"UI/Profile-Menu.js"},{"path":"Core/Puppeteer-Features.js"},{"path":"UI/Control-Panel.js"},{"path":"Core/Puppet-Features.js"},{"path":"Features/Executors/Luck.js"},{"path":"Features/Executors/Sedate.js"},{"path":"Features/Executors/Blindness.js"},{"path":"Features/Executors/Type.js"},{"path":"Features/Executors/Words.js"},{"path":"Features/Executors/Text-Overlay.js"},{"path":"Features/Controls/Luck.js"},{"path":"Features/Controls/Sedate.js"},{"path":"Features/Controls/Blindness.js"},{"path":"Features/Controls/Type.js"},{"path":"Features/Controls/Words.js"},{"path":"Features/Controls/Text-Overlay.js"}];
  const MIN_SOURCE_LENGTH=500;
  if(ROOT[BOOTSTRAP_KEY]){
    console.info(PREFIX,"Loader already started on this page; skipping duplicate execution.");
    return;
  }
  const state={status:"downloading",commit:null,executed:0,startedAt:Date.now()};
  ROOT[BOOTSTRAP_KEY]=state;
  const log=(...args)=>console.info(PREFIX,...args);
  const warn=(...args)=>console.warn(PREFIX,...args);
  const fail=(...args)=>console.error(PREFIX,...args);

  function waitForDocument(){
    if(document.head||document.documentElement)return Promise.resolve();
    return new Promise(resolve=>document.addEventListener("DOMContentLoaded",resolve,{once:true}));
  }

  async function resolveChannelCommit(){
    try{
      const response=await fetch(API_URL+"?puppetFresh="+Date.now(),{
        method:"GET",cache:"no-store",credentials:"omit",mode:"cors",
        headers:{Accept:"application/vnd.github+json"}
      });
      if(!response.ok)throw new Error("GitHub ref lookup returned HTTP "+response.status+".");
      const data=await response.json();
      const sha=data&&data.object&&data.object.sha;
      if(typeof sha!=="string"||!/^[0-9a-f]{40}$/i.test(sha))throw new Error("GitHub main ref response did not contain a commit SHA.");
      log("Resolved "+CHANNEL+" to",sha+".");
      return sha;
    }catch(error){
      warn("Could not resolve a pinned "+CHANNEL+" commit; falling back to cache-busted "+CHANNEL+" URLs.",error);
      return CHANNEL;
    }
  }

  async function downloadSources(){
    const ref=await resolveChannelCommit();
    const stamp=Date.now().toString(36);
    const sources=await Promise.all(SOURCES.map(async(entry,index)=>{
      const url=RAW_BASE+"/"+ref+"/"+entry.path+"?puppetFresh="+stamp+"-"+index;
      log("Downloading",entry.path);
      const response=await fetch(url,{method:"GET",cache:"no-store",credentials:"omit",mode:"cors"});
      if(!response.ok)throw new Error(entry.path+" download failed with HTTP "+response.status+".");
      const source=await response.text();
      const trimmed=source.trimStart().toLowerCase();
      if(source.length<MIN_SOURCE_LENGTH)throw new Error(entry.path+" is unexpectedly small ("+source.length+" characters).");
      if(trimmed.startsWith("<!doctype html")||trimmed.startsWith("<html"))throw new Error(entry.path+" returned HTML instead of JavaScript.");
      if(!source.includes("(() =>"))throw new Error(entry.path+" did not contain the expected IIFE module wrapper.");
      return {path:entry.path,url,source};
    }));
    return {ref,sources};
  }

  function findNonce(){
    const candidate=document.querySelector("script[nonce]");
    return candidate?(candidate.nonce||candidate.getAttribute("nonce")||""):"";
  }

  function makeSourceErrorListener(file,setError){
    return event=>{
      const filename=String(event&&event.filename||"");
      if(filename.includes(file.path)||(file.url&&filename.includes(file.url.split("?")[0]))){
        setError(String(event.message||"The source raised a page error."));
      }
    };
  }

  async function executeInline(file,nonce){
    let blocked=false,runtimeError="";
    const onViolation=event=>{
      const directive=String(event.effectiveDirective||"");
      if(event.blockedURI==="inline"&&directive.startsWith("script-src"))blocked=true;
    };
    const onError=makeSourceErrorListener(file,message=>{runtimeError=message;});
    document.addEventListener("securitypolicyviolation",onViolation,true);
    ROOT.addEventListener("error",onError,true);
    const script=document.createElement("script");
    script.async=false;
    script.nonce=nonce;
    script.textContent=file.source+"\n//# sourceURL="+file.url;
    try{
      (document.head||document.documentElement).appendChild(script);
      script.remove();
    }catch(error){
      runtimeError=error instanceof Error?error.message:String(error);
    }
    await new Promise(resolve=>setTimeout(resolve,25));
    document.removeEventListener("securitypolicyviolation",onViolation,true);
    ROOT.removeEventListener("error",onError,true);
    if(blocked)return false;
    if(runtimeError)throw new Error(file.path+" failed during inline execution: "+runtimeError);
    return true;
  }

  async function executeBlob(file){
    if(typeof Blob!=="function"||!ROOT.URL||typeof ROOT.URL.createObjectURL!=="function")return false;
    const blob=new Blob([file.source+"\n//# sourceURL="+file.url],{type:"text/javascript"});
    const blobUrl=ROOT.URL.createObjectURL(blob);
    return new Promise((resolve,reject)=>{
      const script=document.createElement("script");
      let runtimeError="";
      const onError=makeSourceErrorListener(file,message=>{runtimeError=message;});
      ROOT.addEventListener("error",onError,true);
      script.async=false;
      script.src=blobUrl;
      script.onload=()=>{
        ROOT.removeEventListener("error",onError,true);
        script.remove();
        ROOT.URL.revokeObjectURL(blobUrl);
        if(runtimeError)reject(new Error(file.path+" failed during Blob execution: "+runtimeError));
        else resolve(true);
      };
      script.onerror=()=>{
        ROOT.removeEventListener("error",onError,true);
        script.remove();
        ROOT.URL.revokeObjectURL(blobUrl);
        resolve(false);
      };
      try{(document.head||document.documentElement).appendChild(script);}
      catch{
        ROOT.removeEventListener("error",onError,true);
        script.remove();
        ROOT.URL.revokeObjectURL(blobUrl);
        resolve(false);
      }
    });
  }

  async function executeExternal(file){
    return new Promise((resolve,reject)=>{
      const script=document.createElement("script");
      let runtimeError="";
      const onError=makeSourceErrorListener(file,message=>{runtimeError=message;});
      ROOT.addEventListener("error",onError,true);
      script.async=false;
      script.crossOrigin="anonymous";
      script.src=file.url;
      script.onload=()=>{
        ROOT.removeEventListener("error",onError,true);
        script.remove();
        if(runtimeError)reject(new Error(file.path+" failed during external execution: "+runtimeError));
        else resolve(true);
      };
      script.onerror=event=>{
        ROOT.removeEventListener("error",onError,true);
        script.remove();
        reject(new Error(file.path+" could not execute from its external URL. The page CSP may block raw.githubusercontent.com; inspect script-src. "+String(event&&event.type||"script error")));
      };
      try{(document.head||document.documentElement).appendChild(script);}
      catch(error){
        ROOT.removeEventListener("error",onError,true);
        script.remove();
        reject(error);
      }
    });
  }

  async function executeSource(file,nonce){
    if(nonce){
      const inlineExecuted=await executeInline(file,nonce);
      if(inlineExecuted)return;
      warn("CSP rejected nonce-based inline execution for",file.path+"; trying allowed script sources.");
    }
    const blobExecuted=await executeBlob(file);
    if(blobExecuted)return;
    warn("Blob script execution was blocked or unavailable for",file.path+"; trying its cache-busted GitHub URL.");
    await executeExternal(file);
  }

  // One local account runtime: every player runs both the control UI and local executors.
  function startRuntime() {
    const ROOT = window;
    const INSTANCE_KEY = "__PUPPET_CLIENT_RUNTIME__";
    const previous = ROOT[INSTANCE_KEY];
    if (previous && typeof previous.stop === "function") {
      try { previous.stop(); } catch (error) {
        console.warn("[Puppet Client] Previous runtime cleanup failed:", error);
      }
    }

    let timer = null;
    let stopped = false;
    let memberNumber = null;
    let listener = null;
    let accountStore = null;
    let relationshipSession = null;
    let unsubscribeRelationshipChanges = null;
    let controllerTransport = null;
    let listenerTransport = null;
    let retryAt = 0;
    let pageHideHandler = null;
    const puppeteer = ROOT.PuppetClientPuppeteer;

    function gameIsReady() {
      const member = Number(ROOT.Player?.MemberNumber);
      return Number.isSafeInteger(member) && member > 0 &&
        typeof ROOT.ServerSend === "function" &&
        typeof ROOT.ChatRoomMessage === "function" &&
        !!ROOT.PuppetClientPuppeteer && typeof ROOT.PuppetClientPuppeteer.setIdentity === "function" &&
        !!ROOT.PuppetClientPuppetCore && !!ROOT.PuppetClientPuppetFeatures &&
        !!ROOT.PuppetClientTransport && !!ROOT.PuppetClientSession &&
        !!ROOT.PuppetBondDialogs && !!ROOT.PuppetClientModSDK?.api;
    }

    function syncBondedPuppets(snapshot) {
      if (!controller || !relationshipSession) return;
      const record = snapshot?.record || relationshipSession.getLocalRecord();
      const puppets = (record?.children || [])
        .filter(child => relationshipSession.isVerifiedPuppet(child.memberNumber))
        .map(child => ({ memberNumber: child.memberNumber, name: child.name || String(child.memberNumber) }));
      puppeteer.syncBondedParticipants(puppets);
    }

    function detachAccountRuntime() {
      // A popup must not retain an old account's transaction or action handler
      // after logout, relogin, or a switch to another member number.
      try { ROOT.PuppetBondDialogs?.close?.(); } catch {}
      try { ROOT.PuppetBondDialogs?.setActionHandler?.(null); } catch {}
      try { unsubscribeRelationshipChanges?.(); } catch {}
      unsubscribeRelationshipChanges = null;
      try { controller?.syncBondedParticipants?.([]); } catch {}
      if (controller && puppeteer.getTransport?.()) {
        try { puppeteer.attachTransport(null); } catch (error) {
          console.warn("[Puppet Client] Controller transport cleanup failed:", error);
        }
      }
      try { relationshipSession?.stop?.(); } catch (error) {
        console.warn("[Puppet Client] Relationship session cleanup failed:", error);
      }
      relationshipSession = null;
      try { ROOT.PuppetBondDialogs?.setActionHandler?.(null); } catch {}
      try { controller?.setAuthorization?.(() => false); } catch {}
      try { controller?.setSealed?.(false); } catch {}
      try { ROOT.PuppetClientPuppetFeatures?.stop?.(); } catch (error) {
        console.warn("[Puppet Client] Executor cleanup failed:", error);
      }
      try { listener?.stop?.(); } catch (error) {
        console.warn("[Puppet Client] Local listener cleanup failed:", error);
      }
      try { controllerTransport?.close?.(); } catch {}
      try { listenerTransport?.close?.(); } catch {}
      listener = null;
      if (ROOT.PuppetClientAccountStore === accountStore) delete ROOT.PuppetClientAccountStore;
      accountStore = null;
      controllerTransport = null;
      listenerTransport = null;
      memberNumber = null;
    }

    function startForCurrentAccount() {
      if (stopped || !gameIsReady()) return false;
      const nextMember = String(Number(ROOT.Player.MemberNumber));
      if (memberNumber === nextMember && listener) return true;

      if (memberNumber !== null) detachAccountRuntime();

      const playerName = String(
        ROOT.Player?.Name ||
        ROOT.Player?.Nickname ||
        ROOT.Character?.Name ||
        "Player"
      ).trim() || "Player";

      try {
        // The pre-login floating panel is already built. Re-identify that same
        // controller before attaching a transport, keeping its UI and controls.
        accountStore = ROOT.PuppetClientStorage.create(nextMember);
        ROOT.PuppetClientAccountStore = accountStore;
        puppeteer.setIdentity(nextMember);
        puppeteer.setUiPositions(accountStore.getPanelPositions());

        relationshipSession = ROOT.PuppetClientSession.create({
          memberNumber: nextMember,
          store: accountStore,
          dialogs: ROOT.PuppetBondDialogs
        });
        puppeteer.setAuthorization(id => relationshipSession?.isVerifiedPuppet(id) === true);
        puppeteer.setSealed(relationshipSession.isSealed());
        unsubscribeRelationshipChanges = relationshipSession.subscribeChanges(snapshot =>
          syncBondedPuppets(snapshot)
        );
        ROOT.PuppetBondDialogs.setActionHandler(action =>
          relationshipSession ? relationshipSession.handleAction(action) : false
        );

        const nextListener = ROOT.PuppetClientPuppetCore.create({
          id: nextMember,
          label: playerName,
          metadata: { name: playerName },
          authorizeController: id => relationshipSession?.isVerifiedPuppeteer(id) === true
        });
        const nextControllerTransport = ROOT.PuppetClientTransport.create({
          role: "puppeteer",
          localId: nextMember
        });
        const nextListenerTransport = ROOT.PuppetClientTransport.create({
          role: "puppet",
          localId: nextMember
        });

        const installs = ROOT.PuppetClientPuppetFeatures.compose(nextListener);
        const failed = installs.filter(item => !item.installed);
        if (failed.length) {
          throw new Error("Local feature modules failed to install: " +
            failed.map(item => item.id).join(", "));
        }

        try {
          void nextListener.restorePersistedCommands().catch(error =>
            console.error("[Puppet Client] Saved Puppet feature settings could not be restored.", error)
          );
          puppeteer.attachTransport(nextControllerTransport);
          nextListener.attachTransport(nextListenerTransport);
        } catch (error) {
          ROOT.PuppetClientPuppetFeatures.stop();
          nextListener.stop();
          try { ROOT.PuppetBondDialogs?.close?.(); } catch {}
          try { unsubscribeRelationshipChanges?.(); } catch {}
          unsubscribeRelationshipChanges = null;
          relationshipSession?.stop?.();
          relationshipSession = null;
          ROOT.PuppetBondDialogs?.setActionHandler?.(null);
          nextControllerTransport.close();
          nextListenerTransport.close();
          puppeteer.attachTransport(null);
          throw error;
        }

        listener = nextListener;
        controllerTransport = nextControllerTransport;
        listenerTransport = nextListenerTransport;
        memberNumber = nextMember;
        console.info("[Puppet Client] Unified account runtime connected for member " + nextMember + ".");
        return true;
      } catch (error) {
        retryAt = Date.now() + 3000;
        console.error("[Puppet Client] Account runtime startup failed; retrying after cleanup.", error);
        try { unsubscribeRelationshipChanges?.(); } catch {}
        unsubscribeRelationshipChanges = null;
        try { controller?.syncBondedParticipants?.([]); } catch {}
        try { relationshipSession?.stop?.(); } catch {}
        relationshipSession = null;
        try { ROOT.PuppetBondDialogs?.setActionHandler?.(null); } catch {}
        try { controller?.setAuthorization?.(() => false); } catch {}
        try { controller?.setSealed?.(false); } catch {}
        try { ROOT.PuppetClientPuppetFeatures?.stop?.(); } catch {}
        try { listener?.stop?.(); } catch {}
        if (ROOT.PuppetClientAccountStore === accountStore) delete ROOT.PuppetClientAccountStore;
        accountStore = null;
        try { controllerTransport?.close?.(); } catch {}
        try { listenerTransport?.close?.(); } catch {}
        try { puppeteer.attachTransport(null); } catch {}
        listener = null;
        controllerTransport = null;
        listenerTransport = null;
        memberNumber = null;
        return false;
      }
    }

    const instance = {
      stop() {
        if (stopped) return;
        stopped = true;
        if (timer !== null) {
          clearInterval(timer);
          timer = null;
        }
        if (pageHideHandler) {
          ROOT.removeEventListener("pagehide", pageHideHandler);
          pageHideHandler = null;
        }
        detachAccountRuntime();
        if (ROOT[INSTANCE_KEY] === instance) delete ROOT[INSTANCE_KEY];
      }
    };
    ROOT[INSTANCE_KEY] = instance;

    pageHideHandler = () => instance.stop();
    ROOT.addEventListener("pagehide", pageHideHandler);

    const tick = () => {
      if (stopped) return;
      const currentMember = Number(ROOT.Player?.MemberNumber);
      if (!Number.isSafeInteger(currentMember) || currentMember <= 0) {
        if (memberNumber !== null) detachAccountRuntime();
        return;
      }
      if (Date.now() < retryAt) return;
      if (!gameIsReady()) return;
      startForCurrentAccount();
    };

    timer = setInterval(tick, 500);
    tick();
    console.info("[Puppet Client] Pre-login loader ready; waiting for a logged-in account.");
  }

  async function start(){
    log("Loader matched",location.href);
    log("Waiting for the document before resolving main and downloading source files.");
    await waitForDocument();
    const result=await downloadSources();
    state.commit=result.ref;
    state.status="executing";
    log("All",result.sources.length,"source files downloaded and validated from",result.ref+".");
    const nonce=findNonce();
    if(nonce)log("A page CSP nonce was found; using nonce-authorised inline execution where permitted.");
    else log("No page CSP nonce found; using Blob or cache-busted external-script execution.");
    for(const file of result.sources){
      await executeSource(file,nonce);
      state.executed+=1;
      log("Loaded",file.path,"("+state.executed+"/"+result.sources.length+").");
    }
    startRuntime();
    state.status="ready";
    log("Unified account runtime monitor started.");
  }

  start().catch(error=>{
    state.status="failed";
    state.error=String(error&&error.message||error);
    fail("Startup stopped; no further source files or runtime bootstrap will execute.",error);
  });
})();