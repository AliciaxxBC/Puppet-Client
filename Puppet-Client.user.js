// ==UserScript==
// @name         Puppet Client
// @namespace    https://github.com/AliciaxxBC/Puppet-Client
// @description  One shared Bondage Club client for Puppeteer/Puppet features.
// @version      0.20.0
// @include      /^https:\/\/(?:[a-z0-9-]+\.)*(?:bondageprojects\.elementfx\.com|bondage-europe\.com|bondageeurope\.com|bondageprojects\.com|bondage-asia\.com)(?:\/.*)?$/
// @exclude      *://*/changelog.html*
// @run-at       document-end
// @inject-into  page
// @author       AliciaxxBC
// @noframes
// @grant        none
// @homepageURL  https://github.com/AliciaxxBC/Puppet-Client
// @downloadURL  https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/main/Puppet-Client.user.js
// @updateURL    https://raw.githubusercontent.com/AliciaxxBC/Puppet-Client/main/Puppet-Client.user.js
// ==/UserScript==


(() => {
  "use strict";
  const ROOT=window;
  const PREFIX="[Puppet Client]";
  const REPOSITORY="AliciaxxBC/Puppet-Client";
  const CHANNEL="main";
  const API_URL="https://api.github.com/repos/"+REPOSITORY+"/git/ref/heads/"+CHANNEL;
  const RAW_BASE="https://raw.githubusercontent.com/"+REPOSITORY;
  const BOOTSTRAP_KEY="__PUPPET_CLIENT_REMOTE_LOADER__";
  const LOADER_VERSION="0.18.0";
  const MANIFEST_PATH="dist/manifest.json";
  const MANIFEST_VERSION=1;
  const RUNTIME_CONTRACT_VERSION=1;
  const PROTOCOL_VERSION="PUPPET/1";
  const ALLOWED_BUNDLES=["dist/Puppet-Client.bootstrap.js","dist/Puppet-Client.runtime-1.js","dist/Puppet-Client.runtime-2.js","dist/Puppet-Client.runtime-3.js"];
  const OPTIONAL_BUNDLES=["dist/Puppet-Client.runtime-3.js"];
  const MIN_SOURCE_LENGTH=500;
  const FETCH_ATTEMPTS=3;
  const RETRY_BASE_MS=500;
  const RETRY_MAX_MS=4000;
  const FETCH_TIMEOUT_MS=15000;
  const START_ATTEMPTS=3;
  if(ROOT[BOOTSTRAP_KEY]){
    console.info(PREFIX,"Loader already started on this page; skipping duplicate execution.");
    return;
  }
  const state={status:"downloading",commit:null,executed:0,startedAt:Date.now(),loaderVersion:LOADER_VERSION,failureCategory:null,activeVersion:null,failedVersion:null,health:null,optionalStatus:"deferred",optionalError:null};
  ROOT[BOOTSTRAP_KEY]=state;
  const log=(...args)=>console.info(PREFIX,...args);
  const warn=(...args)=>console.warn(PREFIX,...args);
  const fail=(...args)=>console.error(PREFIX,...args);

  function waitForDocumentBody(){
    if(document.body)return Promise.resolve(document.body);
    return new Promise(resolve=>{
      const finish=()=>{
        if(!document.body)return;
        observer.disconnect();
        document.removeEventListener("DOMContentLoaded",finish);
        resolve(document.body);
      };
      const observer=new MutationObserver(finish);
      observer.observe(document.documentElement||document,{childList:true,subtree:true});
      document.addEventListener("DOMContentLoaded",finish,{once:true});
      finish();
    });
  }

  function showErrorBadge(reason){
    try{
      const parent=document.body||document.documentElement;
      if(!parent)return;
      let badge=document.getElementById("puppet-client-startup-error");
      if(!badge){
        badge=document.createElement("div");
        badge.id="puppet-client-startup-error";
        badge.className="pc-error-badge";
        badge.setAttribute("role","alert");
        badge.style.cssText="position:fixed;z-index:2147483647;top:14px;left:50%;transform:translateX(-50%);max-width:min(720px,94vw);padding:11px 16px;border:1px solid #6f3040;border-left:3px solid #f08a9b;border-radius:10px;background:#1c1116;color:#ffd6dc;box-shadow:0 20px 60px rgba(0,0,0,.65);font:600 12.5px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif;white-space:pre-wrap;overflow-wrap:anywhere;cursor:pointer";
        badge.title="Click to dismiss";
        badge.addEventListener("click",()=>badge.remove());
        parent.appendChild(badge);
      }
      badge.textContent="Puppet Client could not start: "+String(reason||"Unknown startup error")+". Click to dismiss.";
    }catch(error){
      console.error(PREFIX,"Could not display startup error badge:",error);
    }
  }

  ROOT.PuppetClientShowError = showErrorBadge;

  function sleep(ms){
    return new Promise(resolve=>setTimeout(resolve,ms));
  }

  function loaderError(category,message){
    const error=new Error(message);
    error.category=category;
    return error;
  }

  async function fetchWithRetry(url,read,label){
    let lastError=null;
    for(let attempt=1;attempt<=FETCH_ATTEMPTS;attempt+=1){
      let timeout=null;
      try{
        const options={method:"GET",cache:"no-store",credentials:"omit",mode:"cors"};
        if(typeof ROOT.AbortController==="function"){
          const controller=new ROOT.AbortController();
          options.signal=controller.signal;
          timeout=setTimeout(()=>{try{controller.abort();}catch{}},FETCH_TIMEOUT_MS);
        }
        const response=await fetch(url,options);
        if(!response.ok)throw loaderError("network",label+" returned HTTP "+response.status+".");
        return await read(response);
      }catch(error){
        if(error&&typeof error==="object"&&!error.category)error.category="network";
        lastError=error;
        const category=error&&error.category;
        if(category==="manifest"||category==="incompatible-loader"||category==="incompatible-runtime"||category==="protocol")throw error;
        if(attempt<FETCH_ATTEMPTS){
          const delayMs=Math.min(RETRY_MAX_MS,RETRY_BASE_MS*Math.pow(2,attempt-1));
          warn(label+" failed (attempt "+attempt+"/"+FETCH_ATTEMPTS+"); retrying in "+delayMs+" ms.",error);
          await sleep(delayMs);
        }
      }finally{
        if(timeout!==null)clearTimeout(timeout);
      }
    }
    if(lastError&&typeof lastError==="object")throw lastError;
    throw loaderError("network",label+" failed.");
  }

  async function resolveChannelCommit(){
    try{
      return await fetchWithRetry(API_URL+"?puppetFresh="+Date.now(),async response=>{
        const data=await response.json();
        const sha=data&&data.object&&data.object.sha;
        if(typeof sha!=="string"||!/^[0-9a-f]{40}$/i.test(sha))throw loaderError("network","GitHub main ref response did not contain a commit SHA.");
        log("Resolved "+CHANNEL+" to",sha+".");
        return sha;
      },"GitHub ref lookup");
    }catch(error){
      warn("Could not resolve a pinned "+CHANNEL+" commit; using cache-busted "+CHANNEL+" URLs with manifest hash verification.",error);
      return CHANNEL;
    }
  }

  function parseVersion(value){
    if(typeof value!=="string")return null;
    const match=/^(\d+)\.(\d+)\.(\d+)$/.exec(value.trim());
    if(!match)return null;
    return [Number(match[1]),Number(match[2]),Number(match[3])];
  }

  function compareVersions(left,right){
    for(let index=0;index<3;index+=1){
      if(left[index]!==right[index])return left[index]-right[index];
    }
    return 0;
  }

  function validateManifest(value){
    if(!value||typeof value!=="object"||Array.isArray(value))throw loaderError("manifest","Build manifest is not a JSON object.");
    const allowedKeys=["manifestVersion","channel","version","buildId","minLoaderVersion","runtimeContract","protocolVersion","bundles"];
    for(const key of Object.keys(value)){
      if(!allowedKeys.includes(key))throw loaderError("manifest","Build manifest contains an unexpected field: "+key+".");
    }
    if(value.manifestVersion!==MANIFEST_VERSION)throw loaderError("manifest","Build manifest version "+String(value.manifestVersion)+" is incompatible with loader v"+LOADER_VERSION+".");
    if(value.channel!==CHANNEL)throw loaderError("manifest","Build manifest channel is not "+CHANNEL+".");
    if(typeof value.version!=="string"||parseVersion(value.version)===null)throw loaderError("manifest","Build manifest has no valid application version.");
    if(typeof value.buildId!=="string"||!/^[0-9a-f]{8,64}$/i.test(value.buildId))throw loaderError("manifest","Build manifest has no valid build identifier.");
    const minimum=parseVersion(value.minLoaderVersion);
    if(!minimum)throw loaderError("manifest","Build manifest has no valid minimum loader version.");
    const current=parseVersion(LOADER_VERSION);
    if(compareVersions(current,minimum)<0)throw loaderError("incompatible-loader","This installed Puppet Client loader v"+LOADER_VERSION+" is older than the minimum compatible loader v"+value.minLoaderVersion+". Update the one-time userscript.");
    if(value.runtimeContract!==undefined&&value.runtimeContract!==RUNTIME_CONTRACT_VERSION)throw loaderError("incompatible-runtime","Build manifest requires runtime contract "+String(value.runtimeContract)+", but loader v"+LOADER_VERSION+" supports contract "+RUNTIME_CONTRACT_VERSION+".");
    if(value.protocolVersion!==undefined&&value.protocolVersion!==PROTOCOL_VERSION)throw loaderError("protocol","Build manifest requires protocol "+String(value.protocolVersion)+", but loader v"+LOADER_VERSION+" supports "+PROTOCOL_VERSION+".");
    if(!Array.isArray(value.bundles)||value.bundles.length!==ALLOWED_BUNDLES.length)throw loaderError("manifest","Build manifest does not list the required Puppet Client bundles.");
    const seen=new Set();
    value.bundles.forEach((entry,index)=>{
      if(!entry||typeof entry!=="object"||Array.isArray(entry))throw loaderError("manifest","Build manifest contains an invalid bundle entry.");
      const allowedBundleKeys=["order","path","bytes","sha256"];
      for(const key of Object.keys(entry)){
        if(!allowedBundleKeys.includes(key))throw loaderError("manifest","Build manifest bundle "+String(entry.path)+" contains an unexpected field: "+key+".");
      }
      if(entry.path!==ALLOWED_BUNDLES[index])throw loaderError("manifest","Build manifest bundle "+String(entry.path)+" is not allowed at position "+(index+1)+".");
      if(seen.has(entry.path))throw loaderError("manifest","Build manifest lists bundle "+entry.path+" more than once.");
      seen.add(entry.path);
      if(entry.order!==index+1)throw loaderError("manifest","Build manifest bundle order is invalid for "+entry.path+".");
      if(!Number.isInteger(entry.bytes)||entry.bytes<=0)throw loaderError("manifest","Build manifest has an invalid size for "+entry.path+".");
      if(typeof entry.sha256!=="string"||!/^[0-9a-f]{64}$/i.test(entry.sha256))throw loaderError("manifest","Build manifest has no valid SHA-256 for "+entry.path+".");
    });
    return value;
  }

  async function fetchManifest(ref,stamp){
    const url=RAW_BASE+"/"+ref+"/"+MANIFEST_PATH+"?puppetFresh="+stamp+"-manifest";
    log("Downloading build manifest",MANIFEST_PATH);
    const parsed=await fetchWithRetry(url,async response=>{
      const text=await response.text();
      const trimmed=text.trimStart().toLowerCase();
      if(trimmed.startsWith("<!doctype html")||trimmed.startsWith("<html"))throw loaderError("manifest","Build manifest returned HTML instead of JSON.");
      try{return JSON.parse(text);}
      catch(error){throw loaderError("manifest","Build manifest is not valid JSON: "+String(error&&error.message||error));}
    },"Build manifest");
    return validateManifest(parsed);
  }

  function getUtf8Encoder(){
    const Encoder=ROOT.TextEncoder||(typeof TextEncoder==="function"?TextEncoder:null);
    if(typeof Encoder!=="function")return null;
    try{
      const instance=new Encoder();
      return instance&&typeof instance.encode==="function"?instance:null;
    }catch(error){
      warn("TextEncoder could not be constructed.",error);
      return null;
    }
  }

  async function sha256Hex(text){
    const encoder=getUtf8Encoder();
    const subtle=ROOT.crypto&&ROOT.crypto.subtle;
    if(!encoder||!subtle||typeof subtle.digest!=="function")throw new Error("SHA-256 integrity verification is unavailable in this browser context.");
    const bytes=encoder.encode(text);
    const digest=await subtle.digest("SHA-256",bytes);
    return Array.from(new Uint8Array(digest)).map(byte=>byte.toString(16).padStart(2,"0")).join("");
  }

  async function downloadBundle(entry,ref,stamp){
    const url=RAW_BASE+"/"+ref+"/"+entry.path+"?puppetFresh="+stamp+"-"+entry.order;
    log("Downloading",entry.path);
    return fetchWithRetry(url,async response=>{
      const source=await response.text();
      const trimmed=source.trimStart().toLowerCase();
      const encoder=getUtf8Encoder();
      if(!encoder)throw new Error("UTF-8 encoding is unavailable in this browser context; cannot verify "+entry.path+" size.");
      const byteLength=encoder.encode(source).length;
      if(byteLength!==entry.bytes)throw loaderError("integrity",entry.path+" size "+byteLength+" does not match manifest size "+entry.bytes+".");
      if(source.length<MIN_SOURCE_LENGTH)throw loaderError("integrity",entry.path+" is unexpectedly small ("+source.length+" characters).");
      if(trimmed.startsWith("<!doctype html")||trimmed.startsWith("<html"))throw loaderError("integrity",entry.path+" returned HTML instead of JavaScript.");
      if(!source.includes("(() =>"))throw loaderError("integrity",entry.path+" did not contain the expected IIFE module wrapper.");
      const actualHash=await sha256Hex(source);
      if(actualHash.toLowerCase()!==entry.sha256.toLowerCase())throw loaderError("integrity",entry.path+" failed SHA-256 integrity verification.");
      return {path:entry.path,url,source};
    },entry.path);
  }

  const deferred={manifest:null,ref:null,stamp:null,nonce:"",promise:null,status:"idle",error:null,permanentFailure:false,loadedPaths:[]};

  async function downloadBundles(manifest,ref,stamp){
    // Validate every required bundle before executing any application code.
    // Optional UI bundles are still listed in the manifest and verified by the
    // same downloadBundle checks when they are requested.
    const required=manifest.bundles.filter(entry=>!OPTIONAL_BUNDLES.includes(entry.path));
    const files=await Promise.all(required.map(entry=>downloadBundle(entry,ref,stamp)));
    if(files.length!==ALLOWED_BUNDLES.length-OPTIONAL_BUNDLES.length)throw new Error("Not all required Puppet Client bundles were downloaded.");
    return files;
  }

  async function loadOptionalBundles(){
    if(!deferred.manifest)throw loaderError("initialisation","Deferred UI bundles are not available until the application has started.");
    if(deferred.status==="loaded")return {loaded:true,paths:[...deferred.loadedPaths]};
    if(deferred.permanentFailure)throw loaderError("execution","A deferred UI bundle failed during execution. Reload the page to retry safely.");
    if(deferred.promise)return deferred.promise;
    deferred.status="loading";
    state.optionalStatus="loading";
    deferred.promise=(async()=>{
      try{
        const entries=OPTIONAL_BUNDLES.map(path=>{
          const entry=deferred.manifest.bundles.find(item=>item.path===path);
          if(!entry)throw loaderError("manifest","Deferred bundle is missing from the manifest: "+path+".");
          return entry;
        });
        const files=await Promise.all(entries.map(entry=>downloadBundle(entry,deferred.ref,deferred.stamp)));
        for(const file of files){
          await executeSource(file,deferred.nonce);
          deferred.loadedPaths.push(file.path);
          state.executed+=1;
          log("Loaded deferred UI bundle",file.path,"("+state.executed+"/"+ALLOWED_BUNDLES.length+").");
        }
        deferred.status="loaded";deferred.error=null;deferred.promise=null;state.optionalStatus="loaded";state.optionalError=null;
        return {loaded:true,paths:[...deferred.loadedPaths]};
      }catch(error){
        deferred.promise=null;
        deferred.error=error;
        state.optionalError=String(error&&error.message||error);
        if(error&&["execution","integrity","manifest","compatibility"].includes(error.category)){
          deferred.status="failed";deferred.permanentFailure=true;state.optionalStatus="failed";
        }else{
          deferred.status="idle";state.optionalStatus="deferred";
        }
        warn("Deferred UI bundle could not load; core features remain active.",error);
        throw error;
      }
    })();
    return deferred.promise;
  }

  ROOT.PuppetClientRuntime=Object.freeze({
    loadOptionalBundles,
    getOptionalState:()=>({status:deferred.status,loadedPaths:[...deferred.loadedPaths],error:deferred.error?String(deferred.error.message||deferred.error):null})
  });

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
    if(runtimeError)throw loaderError("execution",file.path+" failed during inline execution: "+runtimeError);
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
        if(runtimeError)reject(loaderError("execution",file.path+" failed during Blob execution: "+runtimeError));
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
        if(runtimeError)reject(loaderError("execution",file.path+" failed during external execution: "+runtimeError));
        else resolve(true);
      };
      script.onerror=event=>{
        ROOT.removeEventListener("error",onError,true);
        script.remove();
        reject(loaderError("execution",file.path+" could not execute from its external URL. The page CSP may block raw.githubusercontent.com; inspect script-src. "+String(event&&event.type||"script error")));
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
    let puppetRuntime = null;
    let accountStore = null;
    let relationshipSession = null;
    let unsubscribeRelationshipChanges = null;
    let puppeteerTransport = null;
    let puppetTransport = null;
    let retryAt = 0;
    let pageHideHandler = null;
    let lastWaitingReason = "";
    let gameReadyLogged = false;
    const puppeteer = ROOT.PuppetClientPuppeteer;

    function gameReadiness() {
      const missing = [];
      const member = Number(ROOT.Player?.MemberNumber);
      if (!Number.isSafeInteger(member) || member <= 0) missing.push("logged-in Player.MemberNumber");
      if (typeof ROOT.ServerSend !== "function") missing.push("ServerSend");
      if (typeof ROOT.ChatRoomMessage !== "function") missing.push("ChatRoomMessage");
      if (!ROOT.PuppetClientPuppeteer || typeof ROOT.PuppetClientPuppeteer.setIdentity !== "function") missing.push("PuppetClientPuppeteer");
      if (!ROOT.PuppetClientPuppetCore) missing.push("PuppetClientPuppetCore");
      if (!ROOT.PuppetClientPuppetFeatures) missing.push("PuppetClientPuppetFeatures");
      if (!ROOT.PuppetClientControls) missing.push("PuppetClientControls");
      if (!ROOT.PuppetClientTransport) missing.push("PuppetClientTransport");
      if (!ROOT.PuppetClientSession) missing.push("PuppetClientSession");
      if (!ROOT.PuppetClientTethering) missing.push("PuppetClientTethering");
      if (!ROOT.PuppetClientLogs) missing.push("PuppetClientLogs");
      if (!ROOT.PuppetClientCompat) missing.push("PuppetClientCompat");
      if (!ROOT.PuppetClientHealth || typeof ROOT.PuppetClientHealth.report !== "function") missing.push("PuppetClientHealth");
      if (!ROOT.PuppetClientModSDK?.api) missing.push("PuppetClientModSDK (Mod SDK registration)");
      return {ready:missing.length===0,missing};
    }

    function gameIsReady() {
      return gameReadiness().ready;
    }

    function syncBondedPuppets(snapshot) {
      if (!puppeteer || !relationshipSession) return;
      const record = snapshot?.record || relationshipSession.getLocalRecord();
      const puppets = (record?.children || [])
        .filter(child => relationshipSession.isVerifiedPuppet(child.memberNumber))
        .map(child => ({ memberNumber: child.memberNumber, name: child.name || String(child.memberNumber) }));
      puppeteer.syncBondedParticipants(puppets);
      // Relationship and safety state are live. A Dom Client block disables
      // Dom controls but keeps the panel and the Puppet-side interface.
      puppeteer.setSealed(relationshipSession.isSealed());
      puppeteer.setBlocked?.(record?.blocked === true);
      puppeteer.setDomBlocked?.(!!record?.domBlocked);
      puppeteer.setControlsRestricted?.(snapshot?.restrictionActive === true ||
        record?.controlRestriction?.active === true);
    }

    function detachAccountRuntime() {
      // The panel must not retain an old account's relationship state after
      // logout, relogin, or a switch to another member number.
      try { unsubscribeRelationshipChanges?.(); } catch {}
      unsubscribeRelationshipChanges = null;
      try { puppeteer?.syncBondedParticipants?.([]); } catch {}
      try { puppeteer?.setBlocked?.(false); } catch {}
      try { puppeteer?.setDomBlocked?.(false); } catch {}
      try { puppeteer?.setControlsRestricted?.(false); } catch {}
      if (puppeteer && puppeteer.getTransport?.()) {
        try { puppeteer.attachTransport(null); } catch (error) {
          console.warn("[Puppet Client] Puppeteer transport cleanup failed:", error);
        }
      }
      try { relationshipSession?.stop?.(); } catch (error) {
        console.warn("[Puppet Client] Relationship session cleanup failed:", error);
      }
      relationshipSession = null;
      try { puppeteer?.setAuthorization?.(() => false); } catch {}
      try { puppeteer?.setSealed?.(false); } catch {}
      try { ROOT.PuppetClientPuppetFeatures?.stop?.(); } catch (error) {
        console.warn("[Puppet Client] Executor cleanup failed:", error);
      }
      try { ROOT.PuppetClientControls?.attachRuntime?.(null); } catch {}
      try { puppetRuntime?.stop?.(); } catch (error) {
        console.warn("[Puppet Client] Puppet runtime cleanup failed:", error);
      }
      if (ROOT.PuppetClientPuppet === puppetRuntime) delete ROOT.PuppetClientPuppet;
      try { puppeteerTransport?.close?.(); } catch {}
      try { puppetTransport?.close?.(); } catch {}
      puppetRuntime = null;
      if (ROOT.PuppetClientAccountStore === accountStore) delete ROOT.PuppetClientAccountStore;
      accountStore = null;
      puppeteerTransport = null;
      puppetTransport = null;
      memberNumber = null;
    }

    function startForCurrentAccount() {
      if (stopped || !gameIsReady()) return false;
      const nextMember = String(Number(ROOT.Player.MemberNumber));
      if (memberNumber === nextMember && puppetRuntime) return true;

      if (memberNumber !== null) detachAccountRuntime();

      const playerName = String(
        ROOT.Player?.Name ||
        ROOT.Player?.Nickname ||
        ROOT.Character?.Name ||
        "Player"
      ).trim() || "Player";

      try {
        // The pre-login floating panel is already built. Re-identify that same
        // puppeteer before attaching a transport, keeping its UI and controls.
        accountStore = ROOT.PuppetClientStorage.create(nextMember);
        ROOT.PuppetClientAccountStore = accountStore;
        puppeteer.setIdentity(nextMember);
        puppeteer.setUiPositions(accountStore.getPanelPositions());

        relationshipSession = ROOT.PuppetClientSession.create({
          memberNumber: nextMember,
          store: accountStore
        });
        puppeteer.setAuthorization(id => relationshipSession?.isVerifiedPuppet(id) === true);
        puppeteer.setSealed(relationshipSession.isSealed());
        unsubscribeRelationshipChanges = relationshipSession.subscribeChanges(snapshot =>
          syncBondedPuppets(snapshot)
        );
        ROOT.PuppetClientTethering?.refresh?.();

        const nextPuppet = ROOT.PuppetClientPuppetCore.create({
          id: nextMember,
          label: playerName,
          metadata: { name: playerName },
          authorizePuppeteer: id => relationshipSession?.isVerifiedPuppeteer(id) === true
        });
        ROOT.PuppetClientPuppet = nextPuppet;
        ROOT.PuppetClientControls?.attachRuntime?.({
          setControl: input => {
            const action = input && input.action === "clear" ? "clear" : "set";
            const command = input && input.command ? String(input.command) :
              (ROOT.PuppetClientControls.commandForControl?.(input.controlId, action) ||
                (String(input.controlId || "") + "." + action));
            return puppeteer.sendCommand(command, input && input.payload || {}, input && input.puppetId);
          },
          syncControls: puppetId => puppeteer.syncControlsForParticipant?.(puppetId, true) === true,
          resetPuppetControls: peerId => nextPuppet.resetPuppetControls?.(peerId)
        });
        const nextPuppeteerTransport = ROOT.PuppetClientTransport.create({
          role: "puppeteer",
          localId: nextMember
        });
        const nextPuppetTransport = ROOT.PuppetClientTransport.create({
          role: "puppet",
          localId: nextMember
        });

        const installs = ROOT.PuppetClientPuppetFeatures.compose(nextPuppet);
        const failed = installs.filter(item => !item.installed);
        if (failed.length) {
          const failedDetail = failed.map(item => item.id + (item.error ? " (" + item.error + ")" : "")).join("; ");
          ROOT.PuppetClientCompat?.setFeatureStatus?.("local-features", "degraded", "Failed modules: " + failedDetail);
          console.warn(PREFIX, "Some local feature modules failed to install; unrelated features remain active:", failedDetail);
        } else {
          ROOT.PuppetClientCompat?.setFeatureStatus?.("local-features", "active");
        }

        try {
          const restoreTask = nextPuppet.restorePersistedCommands();
          puppeteer.attachTransport(nextPuppeteerTransport);
          nextPuppet.attachTransport(nextPuppetTransport);
          Promise.resolve(restoreTask).then(restored => {
            if (Array.isArray(restored) && restored.length) {
              console.info("[Puppet Client] Restored saved controls for this account:", restored.join(", "));
            }
          }).catch(error => {
            console.error("[Puppet Client] Saved control records could not be restored.", error);
            showErrorBadge("Saved controls could not be restored: " + String(error && error.message || error));
          });
        } catch (error) {
          ROOT.PuppetClientPuppetFeatures.stop();
          nextPuppet.stop();
          try { unsubscribeRelationshipChanges?.(); } catch {}
          unsubscribeRelationshipChanges = null;
          relationshipSession?.stop?.();
          relationshipSession = null;
          nextPuppeteerTransport.close();
          nextPuppetTransport.close();
          puppeteer.attachTransport(null);
          throw error;
        }

        puppetRuntime = nextPuppet;
        puppeteerTransport = nextPuppeteerTransport;
        puppetTransport = nextPuppetTransport;
        memberNumber = nextMember;
        ROOT.PuppetClientHealth?.logSummary?.({requireAccount:true});
        console.info("[Puppet Client] Unified account runtime connected for member " + nextMember + ".");
        return true;
      } catch (error) {
        retryAt = Date.now() + 3000;
        console.error(PREFIX,"Account runtime startup failed; retrying after cleanup.", error);
        showErrorBadge("Account runtime startup failed: "+String(error&&error.message||error));
        try { unsubscribeRelationshipChanges?.(); } catch {}
        unsubscribeRelationshipChanges = null;
        try { puppeteer?.syncBondedParticipants?.([]); } catch {}
        try { puppeteer?.setBlocked?.(false); } catch {}
        try { puppeteer?.setDomBlocked?.(false); } catch {}
        try { puppeteer?.setControlsRestricted?.(false); } catch {}
        try { relationshipSession?.stop?.(); } catch {}
        relationshipSession = null;
        try { puppeteer?.setAuthorization?.(() => false); } catch {}
        try { puppeteer?.setSealed?.(false); } catch {}
        try { ROOT.PuppetClientPuppetFeatures?.stop?.(); } catch {}
        try { ROOT.PuppetClientControls?.attachRuntime?.(null); } catch {}
        try { puppetRuntime?.stop?.(); } catch {}
        if (ROOT.PuppetClientPuppet === puppetRuntime) delete ROOT.PuppetClientPuppet;
        if (ROOT.PuppetClientAccountStore === accountStore) delete ROOT.PuppetClientAccountStore;
        accountStore = null;
        try { puppeteerTransport?.close?.(); } catch {}
        try { puppetTransport?.close?.(); } catch {}
        try { puppeteer.attachTransport(null); } catch {}
        puppetRuntime = null;
        puppeteerTransport = null;
        puppetTransport = null;
        memberNumber = null;
        return false;
      }
    }

    const instance = {
      stop() {
        if (stopped) return;
        stopped = true;
        if (timer !== null) {
          clearTimeout(timer);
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
      }
      if (Date.now() < retryAt) {
        timer = setTimeout(tick, Math.max(250, retryAt - Date.now()));
        return;
      }
      const readiness = gameReadiness();
      if (!readiness.ready) {
        const reason = readiness.missing.join(", ");
        if (reason !== lastWaitingReason) {
          lastWaitingReason = reason;
          console.info(PREFIX,"Waiting for game/account readiness; missing:",reason);
        }
        timer = setTimeout(tick, document.hidden ? 10000 : 2500);
        return;
      }
      if (!gameReadyLogged) {
        gameReadyLogged = true;
        lastWaitingReason = "";
        console.info(PREFIX,"Game ready; account services and Mod SDK registration are available.");
      }
      const connected = startForCurrentAccount();
      timer = setTimeout(tick, document.hidden ? 15000 : connected ? 5000 : 3000);
    };

    tick();
    console.info(PREFIX,"Pre-login runtime monitor ready; the Puppeteer panel should be visible in minimised form.");
  }

  async function start(){
    log("Loader v"+LOADER_VERSION+" started on",location.href);
    log("Waiting for document.body before creating the panel or loading modules.");
    await waitForDocumentBody();
    log("document.body is ready.");

    state.status="resolving";
    const ref=await resolveChannelCommit();
    state.commit=ref;
    const stamp=Date.now().toString(36)+"-"+Math.random().toString(36).slice(2,8);
    const nonce=findNonce();
    if(nonce)log("A page CSP nonce was found; using nonce-authorised inline execution where permitted.");
    else log("No page CSP nonce found; using Blob or cache-busted external-script execution.");

    const manifest=await fetchManifest(ref,stamp);
    deferred.manifest=manifest;deferred.ref=ref;deferred.stamp=stamp;deferred.nonce=nonce;
    state.buildId=manifest.buildId;
    state.version=manifest.version;
    log("Validated build manifest for version",manifest.version,"build",manifest.buildId,"on",ref+".");

    state.status="downloading";
    const files=await downloadBundles(manifest,ref,stamp);
    log("Downloaded and validated",files.length,"required application bundles from",ref+";",OPTIONAL_BUNDLES.length,"optional UI bundle(s) deferred.");
    const bootstrap=files[0];

    state.status="registering";
    await executeSource(bootstrap,nonce);
    state.executed+=1;
    log("Loaded SDK bootstrap bundle",bootstrap.path,"("+state.executed+"/"+files.length+").");
          if(!ROOT.bcModSdk||typeof ROOT.bcModSdk.registerMod!=="function"){
      throw loaderError("execution","Mod SDK v1.2.0 did not expose window.bcModSdk.registerMod.");
    }
    const registration=ROOT.PuppetClientModSDK;
    if(!registration?.api||typeof registration.api.hookFunction!=="function"){
      throw loaderError("execution","Puppet Client did not register a usable Mod SDK identity. Check for an existing duplicate PuppetClient registration.");
    }
    const registered=ROOT.bcModSdk.getModsInfo?.().some(mod=>mod&&mod.name==="PuppetClient");
    if(!registered)throw loaderError("execution","Puppet Client registration is missing from bcModSdk.getModsInfo().");
    log("Mod SDK registered before login:",registration.identity.fullName,"v"+registration.identity.version);

    state.status="executing";
    for(const file of files.slice(1)){
      await executeSource(file,nonce);
      state.executed+=1;
      log("Loaded runtime bundle",file.path,"("+state.executed+"/"+files.length+").");
    }
    if(!ROOT.PuppetClientTethering){
      throw loaderError("initialisation","Tethering tab did not register inside the Puppet Client panel.");
    }
    if(!ROOT.PuppetClientPuppeteer){
      throw loaderError("initialisation","Puppeteer panel module did not create its runtime.");
    }
    if(!ROOT.PuppetClientLayers){
      throw loaderError("initialisation","Centralized layer priorities did not load.");
    }
    const health=ROOT.PuppetClientHealth;
    if(health&&typeof health.report==="function"){
      const report=health.report();
      state.health=report&&report.summary?report.summary:report;
      if(report&&report.ready===false){
        const missing=Array.isArray(report.failed)?report.failed.join(", "):"required component health check failed";
        throw loaderError("initialisation","Application health check failed: "+missing+".");
      }
    }
    startRuntime();
    state.status="ready";
    state.failureCategory=null;
    state.activeVersion=manifest.version;
    state.failedVersion=null;
    if(ROOT.PuppetClientHealth&&typeof ROOT.PuppetClientHealth.logSummary==="function"){
      try{ROOT.PuppetClientHealth.logSummary();}catch{}
    }
    log("Module loading complete for build"+(manifest.buildId?" "+manifest.buildId:"")+"; account runtime monitor started.");
  }

  async function runLoader(){
    let lastError=null;
    for(let attempt=1;attempt<=START_ATTEMPTS;attempt+=1){
      try{
        await start();
        return;
      }catch(error){
        lastError=error;
        fail("Startup attempt "+attempt+"/"+START_ATTEMPTS+" failed.",error);
        if(state.executed>0)break;
        if(attempt<START_ATTEMPTS){
          state.status="retrying";
          state.error=String(error&&error.message||error);
          const delayMs=Math.min(RETRY_MAX_MS,RETRY_BASE_MS*Math.pow(2,attempt-1));
          await sleep(delayMs);
        }
      }
    }
    state.status="failed";
    state.failureCategory=(lastError&&lastError.category)||"initialisation";
    state.failedVersion=state.version||null;
    state.activeVersion=null;
    state.error=String(lastError&&lastError.message||lastError||"Unknown startup error");
    fail("Startup stopped; no further source files or runtime bootstrap will execute.",lastError);
    showErrorBadge(state.error);
  }

  runLoader();
})();