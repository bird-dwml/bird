/* 專案資產模型：variants[] 為多風格變體（每變體含立繪/剪影/深度圖/視圖；
   views=合翅列印版（front/back/side 三面）、viewsSpread=展翅綁骨版（front/back/top/bottom/side 五方向，空中展翅飛行視角），兩組分開保存；每面為 {image,silhouette,depth}，剪影/深度圖為該面自動衍生，相容舊字串格式），
   頂層 portrait/silhouette/style 為舊欄位相容（= 第一個變體）。
   species：形態核對狀態與來源（自動接單查 Wiki 後填入 features/wiki/verified）。
   qr：動畫觀看頁連結（未建置時 url 空字串、status 規劃中）。
   trashed_assets：回收筒軟刪除標記（只標記不刪檔；還原單到達時移除對應條目與
   rig/qr 物件內的 trashed/trash_id/deleted_at/orphan_downstream 欄位）。 */
window.PROJECTS=[
 {name:"東方澤鵟",style:"natural-history",updated_at:"2026-12-17T14:05:50.000Z",
  portrait:window.HARRIER_PORTRAIT,original:window.HARRIER_ORIGINAL2,
  originals:[
             {src:window.HARRIER_ORIGINAL2,label:"澤鵟DVW_7503.JPG",role:"main"},
             {src:window.HARRIER_ORIGINAL3,label:"澤鵟DVW_8374.JPG",role:"reference"},
             {src:window.HARRIER_ORIGINAL4,label:"澤鵟DVW_8376.JPG",role:"reference"},
             {src:window.HARRIER_ORIGINAL5,label:"澤鵟DVW_8449.JPG",role:"reference"},
             {src:window.HARRIER_ORIGINAL6,label:"澤鵟DVW_8456.JPG",role:"reference"},
             {src:window.HARRIER_ORIGINAL7,label:"澤鵟DVW_8477.JPG",role:"reference"},
             {src:window.HARRIER_ORIGINAL8,label:"澤鵟DVW_8490.JPG",role:"reference"},
             {src:window.HARRIER_ORIGINAL9,label:"澤鵟DVW_8512.JPG",role:"reference"},
             {src:window.HARRIER_ORIGINAL10,label:"澤鵟DVW_8518.JPG",role:"reference"},
             {src:window.HARRIER_ORIGINAL11,label:"澤鵟DVW_8546.JPG",role:"reference"},
             {src:window.HARRIER_ORIGINAL12,label:"澤鵟DVW_8547.JPG",role:"reference"},
             {src:window.HARRIER_ORIGINAL13,label:"澤鵟DVW_8550.JPG",role:"reference"},
             {src:window.HARRIER_ORIGINAL14,label:"澤鵟DVW_8640.JPG",role:"reference"},
             {src:window.HARRIER_ORIGINAL,label:"澤鵟DVW_8992-大圖-編輯.webp",role:"reference"}],
  silhouette:window.HARRIER_SILHOUETTE,sheet:"",
  actions:["拍翅","飛行"],
  variants:[{style:"natural-history",updated_at:"2026-12-17T12:23:57.658Z",portrait:window.HARRIER_PORTRAIT,
    silhouette:window.HARRIER_SILHOUETTE,depth:window.HARRIER_DEPTH,
    views:{
      front:{image:window.HARRIER_VIEW_FRONT,silhouette:window.HARRIER_VIEW_FRONT_SILHOUETTE,depth:window.HARRIER_VIEW_FRONT_DEPTH},
      back:{image:window.HARRIER_VIEW_BACK,silhouette:window.HARRIER_VIEW_BACK_SILHOUETTE,depth:window.HARRIER_VIEW_BACK_DEPTH},
      side:{image:window.HARRIER_VIEW_SIDE,silhouette:window.HARRIER_VIEW_SIDE_SILHOUETTE,depth:window.HARRIER_VIEW_SIDE_DEPTH}},
    viewsSpread:{
      front:{image:window.HARRIER_VIEWSPREAD_FRONT,silhouette:window.HARRIER_VIEWSPREAD_FRONT_SILHOUETTE,depth:window.HARRIER_VIEWSPREAD_FRONT_DEPTH},
      back:{image:window.HARRIER_VIEWSPREAD_BACK,silhouette:window.HARRIER_VIEWSPREAD_BACK_SILHOUETTE,depth:window.HARRIER_VIEWSPREAD_BACK_DEPTH},
      top:{image:window.HARRIER_VIEWSPREAD_TOP,silhouette:window.HARRIER_VIEWSPREAD_TOP_SILHOUETTE,depth:window.HARRIER_VIEWSPREAD_TOP_DEPTH},
      bottom:{image:window.HARRIER_VIEWSPREAD_BOTTOM,silhouette:window.HARRIER_VIEWSPREAD_BOTTOM_SILHOUETTE,depth:window.HARRIER_VIEWSPREAD_BOTTOM_DEPTH},
      side:{image:window.HARRIER_VIEWSPREAD_SIDE,silhouette:window.HARRIER_VIEWSPREAD_SIDE_SILHOUETTE,depth:window.HARRIER_VIEWSPREAD_SIDE_DEPTH}},rig:{glb:"assets/harrier-rig-spread.glb",actions:["拍翅","飛行"],versions:[{id:"spread",label:"展翅版",glb:"assets/harrier-rig-spread.glb",actions:["拍翅","飛行"]}],actionSelection:{"拍翅":{version:"spread",enabled:true},"飛行":{version:"spread",enabled:true}},updated_at:"2026-12-17T11:41:31.000Z"},qr:{url:"https://bird-dwml.vercel.app/qr/harrier.html",playback:"3d",status:"已建置",updated_at:"2026-12-17T11:41:31.000Z"}}],
  trashed_assets:[
    {trashed:true,scope:"variant",stage:"portrait",asset:"portrait",variant_style:"natural-history",cascade:false,orphan_downstream:true,trash_id:"mxrmmdwi65x6e",deleted_at:"2026-12-17T14:00:09.954Z"},
    {trashed:true,scope:"asset",stage:"portrait",asset:"silhouette",variant_style:"natural-history",cascade:false,orphan_downstream:true,trash_id:"mxrmmfp43xpjs",deleted_at:"2026-12-17T14:00:12.280Z"},
    {trashed:true,scope:"asset",stage:"portrait",asset:"depth",variant_style:"natural-history",cascade:false,orphan_downstream:true,trash_id:"mxrmmhinnn0i1",deleted_at:"2026-12-17T14:00:14.639Z"}],
  species:{scientific:"Circus spilonotus",
    wiki:"https://zh.wikipedia.org/wiki/%E7%99%BD%E8%85%B9%E9%B9%9E",
    features:["雌鳥型：奶油色頭頂帶褐色縱紋、顏盤輪廓","深褐色虹膜、灰黑鉤喙、黃色蠟膜","背與翼覆羽紅褐色帶淡色斑駁","飛羽淡灰褐帶深色橫帶、翼尖深褐黑指狀分叉","白腰（尾上覆羽白色）","尾淡灰褐帶多道深色橫帶","腳黃色"],
    verified:true},
  animation_method:"external-3d-rig",rig:{glb:"assets/harrier-rig-spread.glb",actions:["拍翅","飛行"],versions:[{id:"spread",label:"展翅版",glb:"assets/harrier-rig-spread.glb",actions:["拍翅","飛行"]}],actionSelection:{"拍翅":{version:"spread",enabled:true},"飛行":{version:"spread",enabled:true}},updated_at:"2026-12-17T11:41:31.000Z"},qr:{url:"https://bird-dwml.vercel.app/qr/harrier.html",playback:"3d",status:"已建置",updated_at:"2026-12-17T11:41:31.000Z"}}
];
