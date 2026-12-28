import {sceneBase,drawSpectrum,fitText,setFont,ellipsize,layer,hash,random,clamp,lerp,smooth,fitHeadline,drawHeadline,loudnessOf} from '../canvas-kit.mjs';
import {NOISE,HEAD,QUAD,compile,glContext} from '../canvas-gl.mjs';
import {SERIF} from '../canvas-fonts.mjs';

/**
 * 익어가는 들녘: a rice field that ripens while the song is sung. WebGL2, three steps: sky, hills and the far paddies;
 * every near stalk as its own bent ribbon (leaves and ears, lit from behind); then the camera (depth of field, sun
 * shafts, bloom, film). Green dawn mist turns into gold, the ears grow heavy and bow, gusts of wind run over the field.
 * The lyrics stand in the open sky: letters drift in on the wind and melt into the light when their line is over.
 */
const NEAR=.95,FAR=46,EYE=1.62,SEG=12,STALKS=96000,TREE_STRIDE=8;

/** Shared by all passes: light of the hour, wind, ripeness. */
const WORLD=NOISE+`
uniform float unit,focal,time,ripe,mistiness,warm,dusk,wind,seed;uniform vec2 res,vp,sun;uniform float slide;
vec3 sunDir(){return normalize(vec3(sun,1.));}
/** No broken number may reach the mip chain: one would spread over the whole picture. */
vec3 sane(vec3 c){return any(isnan(c))||any(isinf(c))?vec3(0.):clamp(c,0.,24.);}
/** Gusts: long soft fronts travelling over the field, 0 calm … 1 crest. */
float gust(vec2 w){vec2 d=normalize(vec2(1.,-.32));float a=dot(w,d)-time*3.1,b=dot(w,vec2(-d.y,d.x));
 float n=vnoise(vec2(a*.105,b*.052+40.),9999.)*.68+vnoise(vec2(a*.27+7.,b*.12+90.),9999.)*.32;return smoothstep(.36,.80,n);}
/** The field ripens patch by patch, paddy by paddy. */
float ripeAt(vec2 w,float paddy){float n=vnoise(w*.16+vec2(30.,11.),9999.)*.65+vnoise(w*.9+5.,9999.)*.35;return smoothstep(0.,1.,ripe*1.62-.42*n-.20*paddy);}
/** Sun breaking through the clouds: broad patches of light sweeping over the land. */
float patches(vec2 w){float n=vnoise(vec2(w.x*.020-time*.050,w.y*.011+time*.013)+60.,9999.)*.7+vnoise(vec2(w.x*.06-time*.11,w.y*.035)+20.,9999.)*.3;return mix(1.,smoothstep(.30,.66,n),.72);}
vec3 sunColor(){return mix(mix(vec3(.55,.62,.72),vec3(1.,.80,.50),warm),vec3(1.,.50,.20),dusk);}
float sunPower(){return mix(.10,1.,warm)*mix(1.,.86,dusk);}
vec3 ambient(){return mix(mix(vec3(.20,.265,.34),vec3(.27,.30,.33),warm),vec3(.23,.20,.25),dusk);}
/** Colour of the air between here and there, brighter towards the sun. */
vec3 airColor(vec3 v){float m=max(dot(v,sunDir()),0.);vec3 c=mix(mix(vec3(.335,.405,.480),vec3(.52,.50,.45),warm),vec3(.50,.29,.20),dusk);return c*(.78+.25*m)+sunColor()*sunPower()*(pow(m,24.)*.42+pow(m,5.)*.16);}
float airAt(float d,float y){float haze=1.-exp(-d*mix(.0022,.0085,mistiness));float low=(1.-exp(-max(d-2.,0.)*.030*mistiness))*exp(-max(y-.6,0.)*.16);return clamp(haze+low*(1.-haze),0.,1.);}
`;

// ---- Pass 1a: sky, hills, the paddies towards them.
const LAND=HEAD+`layout(location=0) out vec4 o;layout(location=1) out vec4 far;
`+WORLD+`
float fbm(vec2 p){float s=0.,a=.5;for(int i=0;i<5;i++){s+=a*vnoise(p,99999.);p=mat2(1.62,1.18,-1.18,1.62)*p+17.;a*=.5;}return s;}
float cover(vec2 p){vec2 w=vec2(fbm(p*.7+3.),fbm(p*.7+31.));return fbm(p+w*1.1);}
vec3 sky(vec2 q){
 float h=max(q.y,0.);vec3 v=normalize(vec3(q,1.));float m=max(dot(v,sunDir()),0.);
 vec3 low=mix(mix(vec3(.40,.47,.545),vec3(.86,.70,.47),warm),vec3(1.02,.43,.15),dusk),mid=mix(mix(vec3(.24,.315,.41),vec3(.42,.475,.50),warm),vec3(.46,.235,.215),dusk),top=mix(mix(vec3(.115,.170,.25),vec3(.135,.215,.315),warm),vec3(.075,.090,.17),dusk);
 vec3 c=mix(low,mid,smoothstep(0.,.17,h));c=mix(c,top,smoothstep(.10,.52,h));
 vec3 sc=sunColor()*sunPower();c+=sc*(pow(m,900.)*1.5+pow(m,120.)*.55+pow(m,14.)*.20);
 // The disc, veiled by dawn mist.
 float ang=length(q-sun);c+=sc*mix(1.,.10,mistiness)*18.*smoothstep(.0205,.0165,ang);
 // Clouds: bands that thin out towards the zenith, lit from the sun's side, bright along their edges near it.
 vec2 p=vec2(q.x*1.25,1.)/(h+.17);p.y*=1.35;p+=vec2(time*.010,time*.004)+seed;float d=cover(p);
 vec2 to=normalize(vec2((sun.x-q.x)*2.+.0001,.55));float dl=cover(p+to*.20),dens=smoothstep(.47,.76,d),lit=exp(-max(dl-.42,0.)*4.6);
 vec3 dark=mix(mix(vec3(.205,.262,.335),vec3(.330,.340,.365),warm),vec3(.235,.150,.175),dusk),bright=mix(mix(vec3(.45,.52,.59),vec3(1.02,.90,.72),warm),vec3(1.32,.52,.22),dusk);
 vec3 cc=mix(dark,bright,lit*(.45+.55*smoothstep(.45,.0,h)));cc+=sc*pow(m,9.)*(1.-dens*.75)*.75;
 c=mix(c,cc,dens*mix(.60,.88,warm)*smoothstep(.0,.07,h)*(1.-smoothstep(.42,.78,h)*.45));
 // Mist lying on the horizon.
 float veil=exp(-h*mix(26.,7.,mistiness));c=mix(c,airColor(v),veil*mix(.55,.93,mistiness));return c;}
float ridge(float x,float f,float s,float rough){return vnoise(vec2(x*f+s,s),9999.)*.62+vnoise(vec2(x*f*2.3+s*2.,s+3.),9999.)*.27+vnoise(vec2(x*f*7.+s,s+9.),9999.)*.11*rough;}
void main(){
 vec2 q=(gl_FragCoord.xy-vp)/(unit*focal);vec3 v=normalize(vec3(q,1.));vec3 col=sky(q);float px=1./(unit*focal);
 vec3 amb=ambient(),sc=sunColor()*sunPower();float back=pow(max(dot(v,sunDir()),0.),6.);
 // Mountains, one behind the other, paler with every kilometre.
 for(int i=0;i<4;i++){float k=float(i),x=q.x+slide*(.0002+.0004*k);float top=(i==0?.014+.062*ridge(x,1.7,5.,.3):i==1?.008+.050*ridge(x,2.5,21.,.6):i==2?.004+.034*ridge(x,3.6,47.,1.):.0015+.019*ridge(x,8.,83.,2.));
  float tree=i>1?(vnoise(vec2(x*(i==2?170.:310.),k),99999.)-.4)*(i==2?.0016:.0026):0.;top+=tree;
  float dist=i==0?5200.:i==1?2600.:i==2?1250.:520.;float in1=smoothstep(top+px*.9,top-px*.9,q.y);if(in1<=0.)continue;
  float tex=.75+.5*vnoise(vec2(x*(120.+90.*k),q.y*(300.+240.*k)),99999.);vec3 wood=mix(vec3(.040,.066,.036),vec3(.085,.070,.030),ripe*.6)*tex*(amb*1.5+sc*(.10+.35*back));
  float a=1.-exp(-dist*mix(.00052,.0021,mistiness));a=max(a,exp(-max(q.y,0.)*mix(120.,34.,mistiness))*mix(.35,.93,mistiness));col=mix(col,mix(wood,airColor(v),clamp(a,0.,1.)),in1);}
 float depth=900.;
 // The line of trees stands on the far bank and hides where the plain would shrink to a bright thread.
 if(q.y<-.0032){
  // Tops of the rice as one plane, paddy after paddy; the banks between them run across and away.
  float z=(EYE_H)/max(-q.y,1e-5);float x=q.x*z+slide;vec2 w=vec2(x,z);float foot=z*z*px/(EYE_H);
  float run=x*.985+z*.09,along=z-x*.06;float zone=along<54.?0.:floor((log(along/54.)/log(1.46))+1.);float edge=zone<1.?54.:54.*pow(1.46,zone-1.),next=zone<1.?54.:edge*1.46;
  float wide=46.+18.*hash3(vec3(zone,3.,1.)).x,cx=floor(run/wide+hash3(vec3(zone,4.,1.)).x),paddy=zone<1.?0.:hash3(vec3(zone,cx,8.)).x;
  float r=ripeAt(w,paddy*1.4),g=gust(w)*(.35+.65*wind),light=patches(w);
  // Fine grain of thousands of ears, stretched by the flat view; it dissolves into an even tone far away.
  float grain=vnoise(vec2(x*9.,z*3.2),99999.)*.5+vnoise(vec2(x*21.,z*6.5),99999.)*.5;grain=mix(grain,.5,smoothstep(.05,1.1,foot));
  float broad=vnoise(w*vec2(.5,.16),9999.)*.6+vnoise(w*vec2(1.7,.5),9999.)*.4;
  vec3 green=mix(vec3(.068,.135,.032),vec3(.108,.172,.048),paddy),gold=mix(vec3(.430,.295,.095),vec3(.500,.370,.145),paddy);vec3 alb=mix(green,gold,r)*(.52+.62*grain+.34*broad);
  float through=.35+2.1*back+.55*g;col=alb*(amb*1.05+sc*light*through)*(1.+.22*g);
  // Banks: worn grass, a little darker, with a soft shadow in front.
  float bank=zone<1.?smoothstep(1.5+foot,.4,abs(along-54.)):smoothstep(.9+foot*.8,.2,min(along-edge,next-along));float side=fract(run/wide+hash3(vec3(zone,4.,1.)).x);side=min(side,1.-side)*wide;if(zone>0.)bank=max(bank,smoothstep(.8+foot*.02+z*px,.2,side)*.8);
  vec3 grass=mix(vec3(.060,.085,.026),vec3(.155,.120,.050),ripe)*(.7+.5*vnoise(w*vec2(3.,1.2),99999.));col=mix(col,grass*(amb*1.1+sc*light*(.4+1.1*back)),clamp(bank,0.,1.)*.78/(1.+foot*.10));
  // Under the nearest stalks it is dark.
  col*=mix(.16,1.,smoothstep(5.,26.,z));
  col=mix(col,airColor(v),airAt(min(z,520.),.9));depth=z;
 }
 o=vec4(sane(col),1.);far=vec4(depth,0.,0.,1.);
}`.replaceAll('EYE_H',(EYE-.93).toFixed(3));

// ---- Pass 1b: two trees on the rise beyond the paddies. Limbs are thin quads, crowns are clusters of leaves.
const TREE_V=HEAD+WORLD+`in vec2 corner;in vec4 box;in vec4 info;out vec2 uv;flat out vec4 k;out vec3 ray;
void main(){k=info;uv=corner;float a=info.x,sway=(sin(time*.9+info.w*6.)*.6+sin(time*2.3+info.w*17.)*.4)*(.0004+.0011*wind)*max(box.y-.02,0.)*14.;
 vec2 p=corner*box.zw;p=vec2(p.x*cos(a)-p.y*sin(a),p.x*sin(a)+p.y*cos(a))+box.xy+vec2(sway+slide*.0011,0.);ray=vec3(p,1.);vec2 s=vp+p*unit*focal;gl_Position=vec4(s/res*2.-1.,.9,1.);}`;
const TREE_F=HEAD+`layout(location=0) out vec4 o;layout(location=1) out vec4 far;
`+WORLD+`in vec2 uv;flat in vec4 k;in vec3 ray;
void main(){vec3 v=normalize(ray);float back=pow(max(dot(v,sunDir()),0.),10.);vec3 alb;float a=1.;
 if(k.y<.5){alb=vec3(.030,.024,.018);}
 else{float l=length(uv),n=vnoise(uv*3.4+k.w*90.,9999.)*.6+vnoise(uv*8.5+k.w*50.,9999.)*.4;a=smoothstep(.06,-.06,l-.35-n*.78);if(a<.04)discard;alb=mix(mix(vec3(.040,.066,.022),vec3(.105,.064,.020),ripe*.75),vec3(.075,.105,.032),k.z*.6);alb*=.6+.8*n;}
 vec3 c=alb*(ambient()*.85+sunColor()*sunPower()*(.10+k.z*.35+back*.55*k.y));c=mix(c,airColor(v),clamp(1.-exp(-340.*mix(.00042,.0052,mistiness)),0.,1.));o=vec4(sane(c),a);far=vec4(340.,0.,0.,1.);}`;

// ---- Pass 1c: the near field. Everything about a stalk follows from its number, no buffers.
const RICE_V=HEAD+WORLD+`uniform float pixel;out vec2 uv;out vec3 at;flat out vec4 k;flat out vec4 h4;out float along;
vec2 turn(vec2 p,float a){float c=cos(a),s=sin(a);return vec2(p.x*c-p.y*s,p.x*s+p.y*c);}
void main(){
 float id=float(gl_InstanceID);vec3 h=hash3(vec3(id,1.,3.)),j=hash3(vec3(id,2.,5.)),m=hash3(vec3(id,3.,7.));
 float z=${NEAR.toFixed(2)}*pow(${(FAR/NEAR).toFixed(3)},pow(h.x,.92)),reach=(max(vp.x,res.x-vp.x)/(unit*focal))*z*1.05+.8;
 // Planted in rows: the stalks gather in hills on a slightly turned grid.
 vec2 w=vec2((h.y*2.-1.)*reach+slide,z),g=turn(w,.21);vec2 cell=vec2(.27,.165),hill=floor(g/cell+.5);vec3 q=hash3(vec3(hill,11.));
 float az=j.x*6.2831;vec2 out2=vec2(cos(az),sin(az));w=turn(hill*cell+(q.xy-.5)*.13,-.21)+out2*.085*sqrt(j.y);
 float dist=max(w.y,.2);bool ear=m.x<.46;float r=clamp(ripeAt(w,0.)+(m.y-.5)*.22,0.,1.);
 float len=ear?.78+.12*j.z:(.60+.34*j.z)*(1.-.10*r),s=float(gl_VertexID/2)/float(${SEG}),side=float(gl_VertexID&1)*2.-1.;
 // Bending: outward by growth, heavier with ripeness, and downwind by the passing gust.
 float gg=gust(w),flutter=sin(time*(2.6+2.2*m.z)+m.y*40.+w.x*1.7)*.5+sin(time*5.3+m.x*70.)*.25;vec2 blow=normalize(vec2(1.,-.32))*wind*(.10+.62*gg)+out2*.0;blow+=vec2(flutter,flutter*.4)*(.035+.07*gg)*wind;
 // Heavy ears bow mostly downwind, all together; leaves keep pointing everywhere.
 vec2 lean=ear?normalize(mix(out2,vec2(.95,-.30),.30+.45*r)+vec2(1e-3)):out2;
 vec3 p=vec3(w.x,.16,w.y),dir=vec3(0.,1.,0.);float step1=len/float(${SEG});int n=gl_VertexID/2;
 for(int i=0;i<=n;i++){float a=(float(i)+.5)/float(${SEG});
  float grow=ear?.04+.08*j.y+smoothstep(.60,1.,a)*(.22+.40*m.z+r*(1.05+.75*q.z)):.06+.22*j.y+a*a*(.18+1.15*m.z*m.z+.30*r);
  vec2 bend=lean*grow+blow*(ear?.30+a*.95:.35+a*1.15);float th=length(bend);dir=vec3(bend/max(th,1e-4)*sin(th),cos(th)).xzy;if(i<n)p+=dir*step1;}
 vec3 cam=vec3(slide,${EYE.toFixed(2)},0.),see=normalize(p-cam);vec3 across=normalize(cross(dir,see));
 float half2=ear?(s>.66?.0088*pow(sin(clamp((s-.66)/.34,0.,1.)*2.70+.22),.55):.0013):.0058*pow(max(1.-s*.97,0.),.55)*(.42+.58*abs(cos(j.x*9.+s*2.2)));
 // Never thinner than a pixel: far stalks stay calm instead of sparkling.
 float thin=pixel*max(p.z,.3)*.62;half2=max(half2,thin)*(1.-smoothstep(${(FAR*.72).toFixed(1)},${(FAR*.98).toFixed(1)},dist));
 p+=across*side*half2;uv=vec2(side,s);at=p-vec3(slide,0.,0.);k=vec4(ear?1.:0.,r,gg,m.y);h4=vec4(j.z,q.z,.0088*unit*focal/max(w.y,.3),patches(w));along=p.y;
 float Z=p.z;vec2 c=vp*2./res-1.;if(Z<.25){gl_Position=vec4(2.,2.,2.,1.);return;}
 gl_Position=vec4(c.x*Z+2.*unit*focal*(p.x-slide)/res.x,c.y*Z+2.*unit*focal*(p.y-${EYE.toFixed(2)})/res.y,Z*(1.-2.*.3/Z)*.995,Z);}`;
const RICE_F=HEAD+`layout(location=0) out vec4 o;layout(location=1) out vec4 far;
`+WORLD+`in vec2 uv;in vec3 at;flat in vec4 k;flat in vec4 h4;in float along;
void main(){
 vec3 v=normalize(at-vec3(0.,${EYE.toFixed(2)},0.));float facing=max(dot(v,sunDir()),0.),back=pow(facing,7.);float a=1.,s=clamp(uv.y,0.,1.),ux=clamp(uv.x,-1.,1.);vec3 alb;float glow;
 vec3 leafGreen=mix(vec3(.042,.110,.020),vec3(.120,.205,.045),k.w),leafGold=mix(vec3(.250,.205,.062),vec3(.520,.375,.140),k.w);
 if(k.x>.5&&s>.66){ // The ear: rows of grains; close up each grain is its own small highlight.
  float e=(s-.66)/.34,detail=smoothstep(1.6,4.2,h4.z);float row=e*17.-abs(ux)*.9,cell=floor(row);vec2 g=vec2(ux*1.05+(mod(cell,2.)-.5)*.50,fract(row)-.5);g.x=fract(g.x+.5)-.5;
  float d=length(g*vec2(1.75,1.55)+vec2(g.y*.5*sign(ux),0.));float grain=1.-smoothstep(.46,.66,d);a=mix(.80,grain,detail);if(a<.08)discard;
  alb=mix(vec3(.205,.300,.080),mix(vec3(.560,.345,.105),vec3(.760,.540,.230),k.w),smoothstep(.05,.8,k.y));alb*=mix(1.,.42+.90*(1.-smoothstep(0.,.46,length(g-vec2(-.08,.14)))),detail)*(.50+.85*h4.x);glow=.80;
 }else{float vein=1.-.22*smoothstep(.22,.0,abs(ux));alb=mix(leafGreen,leafGold,smoothstep(.10,1.,k.y*1.12-.25*(1.-s)))*vein;alb=mix(alb,vec3(.46,.33,.14),smoothstep(.80,1.,s)*k.y*.5);glow=1.25;}
 // Light reaches only the upper part; deep between the stalks it is dark.
 float up=min(along,1.2),open=smoothstep(.52,1.00,up),shade=mix(.05,1.,open*open);
 float light=h4.w*smoothstep(.60,.98,up)*(.42+.95*h4.x);vec3 c=alb*(ambient()*1.15*shade+sunColor()*sunPower()*light*(.36+.30*k.z+glow*2.35*back+.35*facing));
 // A thin bright rim where the low sun grazes the edges.
 c+=sunColor()*sunPower()*light*pow(facing,20.)*pow(abs(ux),3.)*.20*(.4+alb);
 float dist=length(at-vec3(0.,${EYE.toFixed(2)},0.));c=mix(c,airColor(v),airAt(dist,along)*.96);o=vec4(sane(c),a);far=vec4(at.z,0.,0.,1.);}`;

// ---- Pass 2: the camera.
const LENS=HEAD+WORLD+`uniform sampler2D image,depth;uniform float exposure,maxLod,textBand,textTall,show;out vec4 o;
vec2 suv(vec2 f){return f/res;}
float blur(float z){float c=abs(1./max(z,.4)-1./6.);return min(z<6.?c*.0165:c*.0095,.0175);}
vec3 tone(vec3 x){return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.);}
void main(){
 vec2 uv=suv(gl_FragCoord.xy),asp=vec2(unit/res.x,unit/res.y);float z=texture(depth,uv).r,own=blur(z);
 float turn=hash3(vec3(gl_FragCoord.xy,1.)).x*6.2831;vec3 sum=textureLod(image,uv,0.).rgb;float total=1.;
 // Out of focus: samples on a disc, each spreading as far as its own depth allows.
 for(int i=1;i<44;i++){float r=sqrt(float(i)/44.)*.0175,a=float(i)*2.39996+turn;vec2 u=uv+vec2(cos(a),sin(a))*r*asp;float zz=texture(depth,u).r,b=blur(zz);if(zz>z+.6)b=min(b,own*1.15);float w=smoothstep(r-.0016,r+.0008,b);sum+=min(textureLod(image,u,0.).rgb,vec3(9.))*w;total+=w;}
 vec3 col=sum/total;
 // Sun shafts through mist and leaves, and the bloom of bright air.
 vec2 su=(vp+sun*unit*focal)/res;vec3 rays=vec3(0.);float j=hash3(vec3(gl_FragCoord.xy,5.)).y;for(int i=0;i<26;i++){float f=(float(i)+j)/26.;vec2 u=mix(uv,su,f*.86);vec3 s=textureLod(image,clamp(u,.003,.997),2.5).rgb;rays+=max(s-vec3(.85),0.)*(1.-f*.55);}
 float near=length((uv-su)/asp);col+=min(rays/26.,vec3(1.6))*(.13+.20*mistiness*(1.-mistiness)*4.*.6)*exp(-near*1.5);
 vec3 bloom=vec3(0.);for(int k=0;k<3;k++){float L=min(maxLod,3.+float(k)*1.4),s=exp2(L)*.6/float(textureSize(image,0).y)*res.y/unit;bloom+=(textureLod(image,uv+vec2(s,s)*asp,L).rgb+textureLod(image,uv+vec2(-s,s)*asp,L).rgb+textureLod(image,uv+vec2(s,-s)*asp,L).rgb+textureLod(image,uv+vec2(-s,-s)*asp,L).rgb)*.25;}
 col=mix(col,bloom/3.,.085);
 // A quiet sky behind the words.
 vec2 p=(gl_FragCoord.xy-.5*res)/unit,half2=.5*res/unit;vec2 band=vec2(p.x/(half2.x*.92),(p.y-textBand)/textTall);band*=band;col*=1.-.34*show*exp(-band.y*1.1)*exp(-band.x*band.x);
 col*=1.-.36*smoothstep(.30,1.75,dot(p/half2,p/half2));col*=mix(.46,1.,smoothstep(-half2.y-.02,-half2.y+.21,p.y));
 vec3 c=pow(tone(col*exposure),vec3(1./2.2));
 // Print: a touch of cool in the shadows, warm highlights, soft contrast, fine moving grain.
 float y=dot(c,vec3(.3,.6,.1));c+=mix(vec3(-.010,.000,.014),vec3(.012,.004,-.014),smoothstep(.08,.7,y));c=mix(vec3(y),c,1.05);c=mix(c,c*c*(3.-2.*c),.28);
 float grain=hash3(vec3(gl_FragCoord.xy,floor(time*24.))).x-.5;c+=grain*(.030-.012*y);o=vec4(clamp(c,0.,1.),1.);}`;

// ---- One GL context for every instance: the editor, the picker's thumbnails and the renderer reuse it.
let shared=null;
function trees(){
 const r=random(hash('harvest-trees-2')),rows=[],limbs=[],leaves=[];
 /** A crooked limb splitting into thinner ones; leaf clusters sit around the ends. */
 const grow=(x,y,a,len,wide,level,tree)=>{
  const steps=3;for(let k=0;k<steps;k++){const l=len/steps;a+=(r()-.5)*.22;const nx=x+Math.sin(a)*l,ny=y+Math.cos(a)*l,w=wide*(1-.28*k/steps);limbs.push([(x+nx)/2,(y+ny)/2,w/2,l*.56,-a,0,0,r()*tree.tall]);x=nx;y=ny;}
  if(level>=2)for(let n=0;n<(level>3?8:5);n++){const q=.0030+r()*.0052,d=.0085*r(),b=r()*6.283,ly=y+Math.cos(b)*d-r()*r()*.011*tree.tall;leaves.push([x+Math.sin(b)*d*1.15,ly,q*tree.tall,q*.82*tree.tall,r()*6.28,1,clamp((ly-tree.y)/(.075*tree.tall)-.35+r()*.35,0,1),r()]);}
  if(level<5){const n=level?2:3;for(let k=0;k<n;k++)grow(x,y,a*.80+(k-(n-1)/2)*(level?.74:.50)+(r()-.5)*.35,len*(.72+r()*.12),wide*.64,level+1,tree);}
 };
 for(const tree of [{x:-.030,y:.0040,tall:1.10},{x:.033,y:.0036,tall:.90}])grow(tree.x,tree.y,(r()-.5)*.08,.0225*tree.tall,.0044*tree.tall,0,tree);
 rows.push(...limbs,...leaves);return {data:new Float32Array(rows.flat()),count:rows.length};
}
function renderer(){
 if(shared&&!shared.gl.isContextLost())return shared;
 const canvas=layer(16,16),gl=glContext(canvas);
 const land=compile(gl,QUAD,LAND),tree=compile(gl,TREE_V,TREE_F),rice=compile(gl,RICE_V,RICE_F),lens=compile(gl,QUAD,LENS);
 const corners=gl.createBuffer(),quad=gl.createVertexArray(),grove=gl.createVertexArray(),none=gl.createVertexArray(),buffer=gl.createBuffer(),wood=trees();
 gl.bindBuffer(gl.ARRAY_BUFFER,corners);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),gl.STATIC_DRAW);
 for(const vao of [quad,grove]){gl.bindVertexArray(vao);gl.bindBuffer(gl.ARRAY_BUFFER,corners);gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);}
 gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.bufferData(gl.ARRAY_BUFFER,wood.data,gl.STATIC_DRAW);
 for(const [name,offset] of [['box',0],['info',4]]){const at=gl.getAttribLocation(tree.program,name);gl.enableVertexAttribArray(at);gl.vertexAttribPointer(at,4,gl.FLOAT,false,TREE_STRIDE*4,offset*4);gl.vertexAttribDivisor(at,1);}
 gl.bindVertexArray(null);
 return shared={canvas,gl,land,tree,rice,lens,quad,grove,none,wood:wood.count,samples:Math.min(4,gl.getParameter(gl.MAX_SAMPLES)),raw:gl.createFramebuffer(),flat:gl.createFramebuffer(),w:0,h:0};
}
/** Multisampled targets for drawing and plain textures the lens reads from. */
function targets(g,w,h){
 if(g.w===w&&g.h===h)return;const {gl}=g;for(const it of g.buffers||[])gl.deleteRenderbuffer(it);for(const it of g.textures||[])gl.deleteTexture(it);
 g.buffers=[gl.RGBA16F,gl.R16F,gl.DEPTH_COMPONENT24].map(format=>{const b=gl.createRenderbuffer();gl.bindRenderbuffer(gl.RENDERBUFFER,b);gl.renderbufferStorageMultisample(gl.RENDERBUFFER,g.samples,format,w,h);return b;});
 gl.bindFramebuffer(gl.FRAMEBUFFER,g.raw);[gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1,gl.DEPTH_ATTACHMENT].forEach((at,n)=>gl.framebufferRenderbuffer(gl.FRAMEBUFFER,at,gl.RENDERBUFFER,g.buffers[n]));gl.drawBuffers([gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1]);
 g.levels=Math.floor(Math.log2(Math.max(w,h)))+1;
 g.textures=[[gl.RGBA16F,g.levels],[gl.R16F,1]].map(([format,levels])=>{const t=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,t);gl.texStorage2D(gl.TEXTURE_2D,levels,format,w,h);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,levels>1?gl.LINEAR_MIPMAP_LINEAR:gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,levels>1?gl.LINEAR:gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);return t;});
 g.w=w;g.h=h;
}

export default function harvest(input){
 const base=sceneBase(input,{hue:40}),{width:W,height:H,portrait,u}=base;
 const F=portrait?1.62:1.34,horizon=portrait?.60:.615;
 const TEXT=portrait?{y:H*.335,w:W*.84,size:u*.070,maxH:H*.16}:{y:H*.300,w:W*.78,size:u*.060,maxH:H*.22};
 const SUN=portrait?.035:.225,GROVE=portrait?.135:.360;
 const measure=layer(8,8).getContext('2d'),loudness=loudnessOf(input,base.fps),headline=fitHeadline(measure,base.headline,{size:u*(portrait?.036:.031),room:W*(portrait?.86:.8),weight:700,family:SERIF});
 // How the hour, the field and the wind follow the song.
 const mood=s=>{const p=s.duration?clamp(s.local/s.duration,0,1):0;return {ripe:smooth(.06,.86,p),mistiness:1-smooth(.02,.46,p),warm:smooth(.05,.50,p),dusk:smooth(.66,1,p),wind:.42+.58*loudness(s.i,s.local,s.duration)};};

 function paint(t,s,m,words){
  const g=renderer(),{gl,canvas}=g;if(canvas.width!==W||canvas.height!==H){canvas.width=W;canvas.height=H;}
  const scale=Math.min(1,1440/u),rw=Math.max(2,Math.round(W*scale)),rh=Math.max(2,Math.round(H*scale)),unit=Math.min(rw,rh);targets(g,rw,rh);
  const p=s.duration?clamp(s.local/s.duration,0,1):0,slide=.55*Math.sin(t*.021),sway=.0012*Math.sin(t*.37)+.0007*Math.sin(t*.83+1);
  const rise=lerp(.020,.105,smooth(.05,.52,p))-.043*smooth(.60,1,p);
  const set=(q,w,h,k)=>{gl.useProgram(q.program);gl.uniform2f(q.at('res'),w,h);gl.uniform2f(q.at('vp'),w/2+k*sway,h*(1-horizon)+k*sway*.6);gl.uniform2f(q.at('sun'),SUN-.03*p,rise);
   for(const [name,value] of [['unit',k],['focal',F],['time',t],['ripe',m.ripe],['mistiness',m.mistiness],['warm',m.warm],['dusk',m.dusk],['wind',m.wind],['slide',slide],['seed',(s.i*7.3)%50]])gl.uniform1f(q.at(name),value);};
  gl.bindFramebuffer(gl.FRAMEBUFFER,g.raw);gl.viewport(0,0,rw,rh);gl.disable(gl.BLEND);gl.disable(gl.DEPTH_TEST);gl.depthMask(true);gl.clearDepth(1);gl.clear(gl.DEPTH_BUFFER_BIT);
  set(g.land,rw,rh,unit);gl.bindVertexArray(g.quad);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
  gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
  // The trees keep their place on the rise beside the sun.
  set(g.tree,rw,rh,unit);gl.uniform2f(g.tree.at('vp'),rw/2+unit*(sway+GROVE*F),rh*(1-horizon)+unit*sway*.6);gl.uniform2f(g.tree.at('sun'),SUN-.03*p-GROVE,rise);gl.bindVertexArray(g.grove);gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,g.wood);
  gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LEQUAL);set(g.rice,rw,rh,unit);gl.uniform1f(g.rice.at('pixel'),1/(unit*F));gl.bindVertexArray(g.none);gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,(SEG+1)*2,Math.round(STALKS*clamp(unit/900,.34,1)*(portrait?.72:1)));
  gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);gl.disable(gl.DEPTH_TEST);
  // Resolve colour and distance one after the other into the textures.
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER,g.raw);gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,g.flat);
  for(const n of [0,1]){gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,g.textures[n],0);gl.readBuffer(gl.COLOR_ATTACHMENT0+n);gl.blitFramebuffer(0,0,rw,rh,0,0,rw,rh,gl.COLOR_BUFFER_BIT,gl.NEAREST);}
  gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,g.textures[1]);gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,g.textures[0]);gl.generateMipmap(gl.TEXTURE_2D);
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.viewport(0,0,W,H);set(g.lens,W,H,u);gl.uniform1i(g.lens.at('image'),0);gl.uniform1i(g.lens.at('depth'),1);
  for(const [name,value] of [['exposure',lerp(1.02,.80,m.warm)*lerp(1,1.12,m.dusk)*s.show],['maxLod',g.levels-2],['textBand',(H/2-TEXT.y)/u],['textTall',portrait?.20:.17],['show',words]])gl.uniform1f(g.lens.at(name),value);
  gl.bindVertexArray(g.quad);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);gl.bindVertexArray(null);
  return canvas;
 }

 // ---- Words: every letter is a small picture, so it can drift and dissolve smoothly.
 const blocks=new Map(),letters=new Map();
 const layout=(text,size)=>{const key=size+'|'+text;if(!blocks.has(key)){if(blocks.size>60)blocks.clear();
   const fit=(top,width)=>fitText(measure,text,{size:top,minSize:size*.56,weight:700,family:SERIF,lineHeight:1.46,maxWidth:width,maxHeight:TEXT.maxH,spacing:.01,maxLines:2});let b=fit(size,TEXT.w);
   if(b.lines.length>1)for(let w=TEXT.w*.96;w>TEXT.w*.5;w*=.96){const next=fit(b.font,w);if(next.font<b.font-.01||next.lines.length!==b.lines.length||next.lines.some(l=>l.endsWith('…')))break;b=next;}
   setFont(measure,700,b.font,.01,SERIF);const chars=[],widest=Math.max(...b.lines.map(line=>measure.measureText(line).width));
   b.lines.forEach((line,n)=>{const width=measure.measureText(line).width,y=(n-(b.lines.length-1)/2)*b.font*b.lineHeight;let done='';for(const char of line){const x=measure.measureText(done).width-width/2;done+=char;if(char.trim())chars.push({char,x,y,f:(x+widest/2)/Math.max(1,widest)*.86+n*.14});}});
   blocks.set(key,{font:b.font,chars});}return blocks.get(key);};
 const letter=(char,font)=>{const key=font+'|'+char;if(!letters.has(key)){if(letters.size>420)letters.clear();
   const pad=Math.ceil(font*.55),size=Math.ceil(font*1.5)+pad*2,make=(color,blur,dy=0)=>{const c=layer(size,size),g=c.getContext('2d');if(blur)g.filter=`blur(${font*blur}px)`;setFont(g,700,font,0,SERIF);g.textAlign='left';g.textBaseline='middle';g.fillStyle=color;g.fillText(char,pad,size/2+dy);return c;};
   letters.set(key,{pad,size,sharp:make('#fffaf0',0),soft:make('#fff6e4',.07),glow:make('#ffd48a',.16),shade:make('rgba(14,12,16,.95)',.13,font*.02),edge:make('rgba(14,12,16,.80)',.035,font*.03)});}return letters.get(key);};
 /** inn and out run 0..1 per line: in on the wind from the left, out by melting into warm light. */
 function words(ctx,block,cy,inn,out,alpha){
  if(alpha<=.004||inn<=0||out>=1)return;const {font,chars}=block,rows=[];
  for(const c of chars){const e=smooth(c.f*.52,c.f*.52+.48,inn),o=smooth(c.f*.50,c.f*.50+.50,out);if(e<=.003||o>=.997)continue;const back=(1-e)*(1-e);
   rows.push({c,q:letter(c.char,font),e,o,x:W/2+c.x-back*u*.085+o*o*u*.050,y:cy+c.y+back*u*.016*Math.sin(c.f*9+1)-o*u*.020});}
  const put=(name,strength)=>{for(const r of rows){const a=strength(r)*alpha;if(a>.004){ctx.globalAlpha=Math.min(1,a);ctx.drawImage(r.q[name],r.x-r.q.pad,r.y-r.q.size/2);}}};
  put('shade',r=>.52*r.e*(1-r.o)*(1-r.o));put('edge',r=>.55*r.e*(1-r.o)*(1-r.o));
  put('soft',r=>r.e*(1-r.e)*2.2+(r.o>0?r.o*(1-r.o)*2.2:0));put('sharp',r=>r.e*r.e*(1-r.o)*(1-r.o));
  ctx.globalCompositeOperation='lighter';put('glow',r=>.85*r.o*(1-r.o)*2.2);ctx.globalCompositeOperation='source-over';ctx.globalAlpha=1;
 }
 const timed=new Map();
 const linesOf=s=>{if(!timed.has(s.i))timed.set(s.i,(s.track.cues||[]).filter(c=>Number.isFinite(c.start)&&String(c.text||'').trim()).sort((a,b)=>a.start-b.start));return timed.get(s.i);};
 /** Start and end of a line's two movements: it is whole just after its first syllable and gone before the next one arrives. */
 const phases=(cues,k)=>{const cue=cues[k],next=cues[k+1]?.start??Infinity,gap=next-cue.start,before=k?cue.start-cues[k-1].start:9,inn=Math.min(1.25,before*.34),leave=Number.isFinite(cue.gone)?cue.gone+.2:next-Math.min(1.15,gap*.30),melt=Number.isFinite(cue.gone)?1.9:Math.min(1.25,gap*.33);return {from:cue.start-inn*.72,inn,leave,melt};};

 function draw(ctx,time){
  const s=base.at(time),{t,local}=s,m=mood(s),cues=linesOf(s),live=[];let shown=0;
  cues.forEach((cue,k)=>{if(cue.start-1.5>local||(cues[k+1]?.start??Infinity)+2<local)return;const p=phases(cues,k),inn=clamp((local-p.from)/p.inn,0,1),out=clamp((local-p.leave)/p.melt,0,1);if(inn>0&&out<1){live.push([cue.text,inn,out]);shown=Math.max(shown,Math.min(smooth(0,1,inn),1-smooth(0,1,out)));}});
  // Opening title while the mist still lies on the field.
  const first=cues[0]?.start??Infinity,until=Math.min(first-1.6,local<first?8.5:0),title=until>3?[clamp((local-1)/2.2,0,1),clamp((local-until+1.6)/1.6,0,1)]:null;if(title)shown=Math.max(shown,Math.min(title[0],1-title[1]));
  ctx.drawImage(paint(t,s,m,shown),0,0);
  if(title)words(ctx,layout(s.track.title||'',TEXT.size*1.12),TEXT.y,title[0],title[1],s.show);
  for(const [text,inn,out] of live)words(ctx,layout(text,TEXT.size),TEXT.y,inn,out,s.show);
  drawHeadline(ctx,headline,W/2,H*(portrait?.072:.082),{alpha:s.show,portrait,color:'#fbf3e2',shade:'#14100c'});
  // Song, progress and the measured spectrum, low over the dark foreground.
  const pad=W*(portrait?.09:.055),by=H-u*(portrait?.062:.042),size=u*(portrait?.027:.0225);setFont(ctx,700,size,.03,SERIF);ctx.textAlign='left';ctx.textBaseline='alphabetic';
  const name=ellipsize(ctx,s.track.title||'',W*(portrait?.46:.36));ctx.globalAlpha=.55*s.show;ctx.fillStyle='#0d0a06';ctx.fillText(name,pad+size*.05,by+size*.06);ctx.globalAlpha=.86*s.show;ctx.fillStyle='#f6ead0';ctx.fillText(name,pad,by);
  const bw=W*(portrait?.46:.24),bar=Math.max(1.5,u*.0022),bt=by+size*.72;ctx.globalAlpha=.26*s.show;ctx.fillRect(pad,bt,bw,bar);ctx.globalAlpha=.9*s.show;ctx.fillStyle='#ffd27a';ctx.fillRect(pad,bt,bw*s.progress,bar);ctx.globalAlpha=1;
  if(s.frame&&s.show>.05){const sw=W*(portrait?.28:.17),sh=u*.044;drawSpectrum(ctx,{kind:base.options.spectrum,bins:s.frame.bins,waveform:s.frame.waveform,color:base.options.color,tint:[255,216,140],alpha:.72*s.show,amp:.9,x:W-pad-sw,y:bt+bar-sh,width:sw,height:sh});}
 }
 return {draw,duration:base.total};
}
