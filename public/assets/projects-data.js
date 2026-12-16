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
  qr:{url:"",status:"規劃中"}}
];
