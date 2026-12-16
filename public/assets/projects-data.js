/* 專案資產模型：variants[] 為多風格變體（每變體含立繪/剪影/深度圖/三視圖），
   頂層 portrait/silhouette/style 為舊欄位相容（= 第一個變體）。
   species：形態核對狀態與來源（自動接單查 Wiki 後填入 features/wiki/verified）。
   qr：動畫觀看頁連結（未建置時 url 空字串、status 規劃中）。 */
window.PROJECTS=[
 {name:"藍腹鷴",style:"natural-history",
  portrait:window.PHEASANT_PORTRAIT,original:window.PHEASANT_ORIGINAL,
  originals:[{src:window.PHEASANT_ORIGINAL,label:"主圖",role:"main"}],
  silhouette:window.PHEASANT_SILHOUETTE,sheet:"",
  actions:["待機","走路","游泳","理毛","拍翅","飛行"],
  variants:[{style:"natural-history",portrait:window.PHEASANT_PORTRAIT,
    silhouette:window.PHEASANT_SILHOUETTE,depth:window.PHEASANT_DEPTH,
    views:{front:"",back:"",side:""}}],
  species:{scientific:"Lophura swinhoii",wiki:"",features:[],verified:false},
  qr:{url:"",status:"規劃中"}},
 {name:"小水鴨",style:"natural-history",
  portrait:window.TEAL_PORTRAIT,original:window.TEAL_ORIGINAL,
  originals:[{src:window.TEAL_ORIGINAL,label:"主圖",role:"main"}],
  silhouette:window.TEAL_SILHOUETTE,sheet:window.HANDDRAWN_SHEET,
  actions:["待機","走路","游泳","理毛","拍翅","飛行"],
  variants:[{style:"natural-history",portrait:window.TEAL_PORTRAIT,
    silhouette:window.TEAL_SILHOUETTE,depth:window.TEAL_DEPTH,
    views:{front:"",back:"",side:""}}],
  species:{scientific:"Anas crecca",wiki:"",features:[],verified:false},
  qr:{url:"",status:"規劃中"}},
 {name:"東方澤鵟",style:"realistic-watercolor",
  portrait:window.HARRIER_PORTRAIT,original:window.HARRIER_ORIGINAL,
  originals:[{src:window.HARRIER_ORIGINAL,label:"主圖",role:"main"}],
  silhouette:window.HARRIER_SILHOUETTE,sheet:"",
  actions:["飛行"],
  variants:[{style:"realistic-watercolor",portrait:window.HARRIER_PORTRAIT,
    silhouette:window.HARRIER_SILHOUETTE,depth:window.HARRIER_DEPTH,
    views:{front:"",back:"",side:""}}],
  species:{scientific:"Circus spilonotus",
    wiki:"https://zh.wikipedia.org/wiki/%E7%99%BD%E8%85%B9%E9%B9%9E",
    features:["雌鳥型斑駁褐色（非雄鳥黑白灰）","頭頸淡皮黃色密布褐色縱紋、顏盤輪廓","飛羽灰褐色具深色橫帶、翼尖深色","尾褐色具深色橫帶","喙灰色、蠟膜與腳黃色","雙翼淺V形飛行姿態"],
    verified:true},
  qr:{url:"",status:"規劃中"}}
];
