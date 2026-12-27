import {sceneBase,drawSpectrum,frameAt,fitText,drawBlock,setFont,ellipsize,layer,hash,random,clamp,lerp} from '../canvas-kit.mjs';

/**
 * 비 내리는 고속도로: driving alone at night, seen through the windshield. Drawn with WebGL2 in two passes:
 * the road (HDR, out of focus: lamps, traffic, apartment towers and their streaks on the wet asphalt), then the
 * glass in front of it (drops that refract the road and creep up in the driving wind, the dark dashboard). The picture
 * follows the song: loud parts ease the rain and open up the city, and the last part drives into dawn.
 * The lyrics rise line by line in front of it; title and headline are ordinary 2D text too.
 */
const LAMP_GAP=42,SPEED=22,WRAP=4200,CAM=1.25,MAX_SPRITES=1400,STRIDE=11;

const NOISE=`
uvec3 pcg(uvec3 v){v=v*1664525u+1013904223u;v.x+=v.y*v.z;v.y+=v.z*v.x;v.z+=v.x*v.y;v^=v>>16u;v.x+=v.y*v.z;v.y+=v.z*v.x;v.z+=v.x*v.y;return v;}
vec3 hash3(vec3 p){return vec3(pcg(uvec3(ivec3(floor(p))+ivec3(70000))))/4294967295.;}
float vnoise(vec2 p,float wrapY){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
 float y0=mod(i.y,wrapY),y1=mod(i.y+1.,wrapY);
 return mix(mix(hash3(vec3(i.x,y0,7.)).x,hash3(vec3(i.x+1.,y0,7.)).x,f.x),mix(hash3(vec3(i.x,y1,7.)).x,hash3(vec3(i.x+1.,y1,7.)).x,f.x),f.y);}
`;
const HEAD='#version 300 es\nprecision highp float;precision highp int;\n';
const QUAD=HEAD+'in vec2 corner;void main(){gl_Position=vec4(corner,0.,1.);}';

// ---- Pass 1a: sky, asphalt, lane paint, barriers.
const ROAD=HEAD+NOISE+`
uniform vec2 res;uniform vec2 vp;uniform float unit,focal,travel,curve,dawn,city,lampPower,wet;out vec4 o;
const vec3 AMBER=vec3(1.,.56,.22);
float lampLight(vec2 g){float s=0.;float zz=g.y+mod(travel,${LAMP_GAP}.),n=floor(zz/${LAMP_GAP}.+.5);
 for(float k=-1.;k<=1.;k++){float dz=zz-(n+k)*${LAMP_GAP}.;float dx=g.x-5.4;s+=pow(1.+(dx*dx+dz*dz)/64.,-1.6);float dl=zz-(n+k+.5)*${LAMP_GAP}.;float dy=g.x+16.;s+=.8*pow(1.+(dy*dy+dl*dl)/64.,-1.6);}
 return s;}
float line(float x,float at,float w,float soft){return smoothstep(w+soft,w,abs(x-at));}
void main(){
 vec2 q=(gl_FragCoord.xy-vp)/(unit*focal);float px=1./(unit*focal);
 // Sky: overcast night lit from below by the city, then dawn along the horizon.
 float h=max(q.y,0.);vec2 cl=vec2(q.x*2.2+travel*.0006,h*7.);float cloud=vnoise(cl*1.3,9999.)*.6+vnoise(cl*2.9+4.,9999.)*.4;
 vec3 night=mix(vec3(.0125,.0130,.0190),vec3(.0016,.0024,.0060),smoothstep(0.,.42,h));
 night+=vec3(.052,.028,.013)*(.35+.85*city)*exp(-h*10.)*(.45+1.1*cloud);
 vec3 rise=mix(vec3(.95,.42,.19),vec3(.30,.22,.30),smoothstep(0.,.13,h));rise=mix(rise,vec3(.045,.085,.19),smoothstep(.08,.40,h));
 rise*=.62+.5*cloud;rise+=vec3(1.,.45,.16)*.55*exp(-h*22.)*exp(-(q.x-.05)*(q.x-.05)*4.8);
 vec3 sky=mix(night,rise,dawn*.85),col=sky;
 // Low hills in the haze.
 float hill=.018+.030*vnoise(vec2(q.x*3.+7.,1.),9999.)+.008*vnoise(vec2(q.x*13.,3.),9999.);
 col=mix(col,mix(vec3(.0022,.0030,.0052),vec3(.070,.062,.085),dawn),smoothstep(hill+.004,hill-.004,q.y));
 vec3 haze=mix(vec3(.017,.0125,.0105)*(.6+.7*city),vec3(.26,.16,.14),dawn);
 if(q.y<0.){
  float z=${CAM}/max(-q.y,1e-4),x=q.x*z-curve*z*z,wz=z+travel,foot=z*z*px/${CAM};
  float e=lampLight(vec2(x,z))*lampPower;
  // Wet asphalt: long streaks along the driving direction (motion blurred), darker polished tyre tracks.
  float streak=vnoise(vec2(x*3.1,wz*.05),210.)*.6+vnoise(vec2(x*8.7,wz*.1),420.)*.4;
  float lane=abs(fract((x+1.75)/3.5)-.5)*2.;float track=smoothstep(.25,.0,abs(lane-.48));
  float gritz=vnoise(vec2(x*23.,wz*.2),840.);vec3 asphalt=vec3(.0215,.0222,.0250)*(.45+.85*streak+.35*gritz*exp(-z*.05));
  vec3 lit=asphalt*(e*AMBER*2.4+vec3(.012,.014,.020));
  // Our own headlights on the lane ahead.
  float beam=exp(-x*x/((1.4+z*.13)*(1.4+z*.13)))*smoothstep(4.,11.,z)*exp(-z*.032);lit+=asphalt*vec3(1.,.95,.86)*beam*2.6;
  // The sky and the lamps' glow mirrored by standing water, stronger at grazing angles.
  float fres=pow(clamp(1.+q.y*1.15,0.,1.),5.)*wet;float pool=.35+.65*smoothstep(.35,.75,vnoise(vec2(x*.55,wz*.05),210.)+track*.25);
  lit+=(mix(vec3(.022,.018,.017)*(1.+city),mix(vec3(.62,.34,.24),vec3(.10,.13,.22),clamp(-q.y*2.6,0.,1.)),dawn)+AMBER*e*.055)*fres*pool*pool*1.05;
  // Paint: dashed white lanes (10 m on, 10 m off), solid shoulder line, yellow median line.
  float soft=.02+z*px*1.5,cycle=mod(wz,20.),sm=.35+foot;float dash=smoothstep(0.,sm,cycle)*smoothstep(10.+sm,10.,cycle);dash=mix(dash,.5,clamp(foot/14.,0.,1.));
  float white=(line(x,-1.75,.075,soft)+line(x,1.75,.075,soft))*dash+line(x,5.25,.09,soft);float far=1./(1.+foot*.05);
  float wear=.65+.35*vnoise(vec2(x*20.,wz*.1),420.);vec3 paint=vec3(.9)*white+vec3(.95,.60,.12)*line(x,-5.1,.09,soft);
  lit+=paint*wear*far*(e*AMBER*.34+vec3(1.,.95,.88)*beam*.55+vec3(.35,.34,.40)*dawn*.35+.006);
  lit+=asphalt*dawn*vec3(1.1,.95,1.1)*.9;
  float ground=smoothstep(7.2,6.4,x)*smoothstep(-20.5,-19.5,x);lit=mix((vec3(.0030,.0036,.0030)*(.4+e*.9)+vec3(.026,.029,.028)*dawn)*(.6+.8*vnoise(vec2(x*.9,wz*.1),420.)),lit,ground);
  col=mix(lit,haze,1.-exp(-z*.0052));
 }
 // Median barrier and right guard rail: vertical planes at a fixed distance beside the road.
 for(int side=0;side<2;side++){
  float X=side==0?-5.75:6.5,z=X/(abs(q.x)<1e-4?1e-4:q.x);if(z<=0.)continue;
  for(int k=0;k<4;k++){float d=q.x-curve*z;if(d*X<=0.){z=-1.;break;}z=X/d;}
  if(z<=0.||z>600.)continue;float y=${CAM}+q.y*z,wz=z+travel,e=lampLight(vec2(X,z))*lampPower;float edge=.012+z*px*1.5;
  if(side==0){float m=smoothstep(.86+edge,.86-edge,y)*smoothstep(-edge,edge,y);
   vec3 c=vec3(.085,.082,.078)*(.75+.3*vnoise(vec2(y*6.,wz*.1),420.))*(e*AMBER*1.1+vec3(.02,.024,.034)+dawn*vec3(.75,.62,.68));c*=.55+.5*smoothstep(0.,.8,y);
   float beam=exp(-z*.05)*smoothstep(5.,14.,z);c+=vec3(.05,.047,.043)*beam;col=mix(col,mix(c,haze,1.-exp(-z*.0052)),m);
  }else{float rail=smoothstep(.82+edge,.82-edge,y)*smoothstep(.50-edge,.50+edge,y);float wave=.55+.45*cos((y-.66)*38.);
   float post=smoothstep(.55,.40,abs(mod(wz,4.)-2.))*smoothstep(.5+edge,.5-edge,y)*smoothstep(-edge,edge,y)*.9;
   vec3 c=vec3(.115,.115,.120)*wave*(e*AMBER*1.0+vec3(.02,.024,.034)+dawn*vec3(.62,.52,.60));float beam=exp(-z*.045)*smoothstep(5.,14.,z);c+=vec3(.038,.036,.033)*beam*wave;c=mix(c,vec3(.010,.010,.011)*(1.+e)+vec3(.040,.036,.040)*dawn,(1.-rail)*post);
   col=mix(col,mix(c,haze,1.-exp(-z*.0052)),max(rail,post));}
 }
 o=vec4(max(col,0.),1.);
}`;

// ---- Pass 1b: lights and dark shapes, one instanced batch from far to near. Alpha 0 adds light, alpha 1 covers.
// kind 0 lens disc · 1 streak on wet asphalt · 2 soft glow · 3 box · 4 car from behind
const SPRITE_V=HEAD+`in vec2 corner;in vec4 box;in vec4 color;in vec3 info;uniform vec2 res;out vec2 uv;flat out vec4 c;flat out vec3 k;flat out vec2 size;
void main(){uv=corner;c=color;k=info;size=box.zw;vec2 p=box.xy+corner*box.zw;gl_Position=vec4(p/res*2.-1.,0.,1.);}`;
const SPRITE_F=HEAD+NOISE+`in vec2 uv;flat in vec4 c;flat in vec3 k;flat in vec2 size;uniform vec2 vp;uniform float unit,focal,travel,curve;out vec4 o;
float box2(vec2 p,vec2 b,float r){vec2 d=abs(p)-b+r;return length(max(d,0.))+min(max(d.x,d.y),0.)-r;}
void main(){
 int kind=int(k.x+.5);
 if(kind==0){ // A defocused point: flat disc with a slightly brighter rim and soft blades; streched discs keep round ends.
  vec2 p=uv*size;float r=min(size.x,size.y);vec2 d=max(abs(p)-(size-r),0.);float l=length(d)/r;float a=atan(p.y,p.x);l*=1.+.025*cos(a*7.+k.z);
  float m=smoothstep(1.,1.-max(.10,2./r),l)*(.78+.34*smoothstep(.45,.95,l));o=vec4(c.rgb*m,0.);
 }else if(kind==1){
  float below=vp.y-gl_FragCoord.y;if(below<=0.){discard;}
  float z=${CAM}*unit*focal/below,x=(gl_FragCoord.x-vp.x)/(unit*focal)*z-curve*z*z,wz=z+travel;
  float ripple=vnoise(vec2(x*2.6,wz*.25),1050.)*.55+vnoise(vec2(x*.8,wz*.1),420.)*.45;ripple=mix(ripple,.5,smoothstep(25.,110.,z));
  float w=uv.x+(ripple-.5)*.55;float m=exp(-w*w*5.)*exp(-uv.y*uv.y*3.2)*(1.-uv.y*uv.y);float hid=smoothstep(-5.5,-6.1,x)*smoothstep(-19.5,-17.,x)+smoothstep(6.3,7.,x);o=vec4(c.rgb*max(m,0.)*(.35+1.3*ripple)*(1.-hid*.92),0.);
 }else if(kind==2){float l=length(uv);float m=max(0.,1.-l);o=vec4(c.rgb*m*m*m,0.);
 }else if(kind==3){vec2 e=k.y/size;vec2 m=smoothstep(vec2(1.),1.-min(e*2.,vec2(1.)),abs(uv));float a=m.x*m.y;o=vec4(c.rgb*a,c.a*a);
 }else{ // Car seen from behind: body, cabin with a faint rear window, all softened by the focus.
  float s=k.y/size.y;vec2 p=uv;float body=box2(p-vec2(0.,-.32),vec2(.92,.50),.22),cab=box2(p-vec2(0.,.42),vec2(.70-.16*p.y,.46),.26);float d=min(body,cab);float a=smoothstep(s,-s,d);
  float win=smoothstep(s,-s,box2(p-vec2(0.,.42),vec2(.56-.14*p.y,.26),.14));vec3 col=c.rgb*(.55+.45*p.y)+win*vec3(.010,.011,.014);
  float shade=exp(-(p.y+.95)*(p.y+.95)*81.)*exp(-p.x*p.x*1.6);a=max(a,shade*.8);o=vec4(col*a,a);
 }
}`;

// ---- Pass 2: the windshield, dashboard and the camera's response.
const GLASS=HEAD+NOISE+`
uniform vec2 res;uniform sampler2D road;uniform float unit,time,rain,dash,interior,exposure,dawn,seed,textBand;uniform vec2 maxLod;out vec4 o;
vec3 view(vec2 p,float lod){return textureLod(road,clamp(p*unit/res+.5,.002,.998),lod).rgb;}
/** Straight up on the glass is slightly outward: the wind fans out from the middle of the bonnet. */
vec2 fan(vec2 p){return vec2(p.x/(1.+.24*(p.y+.5)),p.y);}
/** One grid of drops creeping up in columns, each column in its own stops and starts; drops come and go on the way. */
void beads(vec2 p,float cell,float id,float dens,float speed,inout vec4 best){
 vec2 w=fan(p);float i=floor(w.x/cell);vec3 c=hash3(vec3(i,id*41.,seed+9.));float tt=time*(.65+.7*c.x)+c.y*60.;
 float gy=(w.y-speed*(tt+.92*sin(tt*.8+c.z*6.2831)/.8))/(cell*1.12)+c.z,j=floor(gy);vec2 f=vec2(fract(w.x/cell),gy-j)-.5;
 vec3 h=hash3(vec3(i,j,id*13.+seed));float T=9.+12.*h.x,ph=time/T+h.y*9.,n=floor(ph),age=(ph-n)*T;vec3 k=hash3(vec3(i+n*17.,j+n*31.,id*13.+5.+seed));
 float r=(.10+.25*k.y*k.y)*smoothstep(k.x-.02,k.x+.10,dens)*smoothstep(0.,.35,age)*(1.-smoothstep(T-1.6,T,age));if(r<.02)return;
 vec2 at=(vec2(k.z,h.z)-.5)*(1.-2.8*r)*.96,d=f-at;d.y*=d.y>0.?1.02:.80;float an=atan(d.y,d.x),l=length(d)/r*(1.+.09*sin(an*2.+h.x*6.)+.05*sin(an*3.+k.y*9.));
 if(l<1.&&1.-l>best.z)best=vec4(d/r,1.-l,r*cell);}
/** Heavy drops the wind drives up in stops and starts, leaving a cleared trail with small beads behind them. */
void runner(vec2 p,float col,float id,float dens,inout vec4 best,inout float trail){
 vec2 g=fan(p);float x=g.x/col,i=floor(x);vec3 h=hash3(vec3(i,id*29.+2.,seed));float T=4.5+5.*h.x,ph=time/T+h.y*5.,n=floor(ph),tt=(ph-n)*T;vec3 k=hash3(vec3(i,n,id*29.+3.+seed));if(k.x>dens*.95)return;
 float dur=2.6+1.8*k.y,q=clamp(tt/dur,0.,1.);q=q+sin(q*18.85)/20.5;float low=-.5*res.y/unit+(res.y/unit)*k.z*.62,len=.38+.55*k.y,y=low+len*pow(max(q,0.),1.25),cx=(i+.5+(h.z-.5)*.5)*col+.005*sin(p.y*24.+k.z*9.)+.003*sin(p.y*61.);
 float r=.0070+.0050*k.z,gone=1.-smoothstep(dur,dur+.7,tt),grow=smoothstep(0.,.25,tt);
 if(gone*grow>.05){vec2 d=vec2(g.x-cx,p.y-y);d.y*=d.y<0.?.55:1.;float l=length(d)/(r*gone*grow);if(l<1.&&1.-l>best.z*.5)best=vec4(d/r,1.-l,r);}
 if(p.y<y&&p.y>low){float passed=dur*pow(clamp((p.y-low)/len,0.,1.),1./1.25),since=max(tt-passed,0.);trail=max(trail,smoothstep(r*.80,r*.35,abs(g.x-cx))*exp(-since*.55));
  float cy=floor(p.y/.021);vec3 b=hash3(vec3(i,cy,n+id*7.));vec2 d=vec2(g.x-cx-(b.x-.5)*r,p.y-(cy+.5)*.021);float br=r*(.18+.30*b.y)*(1.-smoothstep(1.6,3.2,since)),l=length(d)/max(br,1e-5);if(b.z<.55&&l<1.&&1.-l>best.z)best=vec4(d/br,1.-l,max(br,.0008));}}
vec3 tone(vec3 x){x*=exposure;return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.);}
void main(){
 vec2 p=(gl_FragCoord.xy-.5*res)/unit,half2=.5*res/unit;
 vec4 best=vec4(0.);float trail=0.;
 // Fewer drops where the lyrics rise, so road and words stay readable.
 float calm=1.-.45*exp(-pow(abs(p.y-textBand)/.24,2.))*exp(-pow(abs(p.x)/(half2.x*.62),4.)),amount=rain*calm;
 beads(p,.014,1.,amount*.50,.012,best);beads(p,.019,5.,amount*.48,.020,best);beads(p,.028,2.,amount*.46,.034,best);beads(p,.045,3.,amount*.42,.055,best);beads(p,.075,4.,amount*.34,.080,best);
 runner(p,.050,1.,rain,best,trail);runner(p+vec2(.043,0.),.075,2.,rain,best,trail);runner(p+vec2(.021,0.),.120,3.,rain,best,trail);
 // Fine spray softens the view a little; a running drop clears its path. Thin water slides up the glass.
 float mist=rain*.62*(1.-trail),lod=mist*1.6;vec2 film=vec2(vnoise(vec2(p.x*34.,p.y*9.-time*1.1+400.),9999.),vnoise(vec2(p.x*29.+40.,p.y*8.-time*.9+900.),9999.))-.5;vec2 pull=film*.0045*rain*(1.+trail);
 float j=hash3(vec3(gl_FragCoord.xy,3.)).x*6.2831;vec2 jit=vec2(cos(j),sin(j))*exp2(lod)*.5/unit*(res.y/float(textureSize(road,0).y));
 vec3 col=(view(p+pull+jit,lod)+view(p+pull-jit,lod))*.5;
 // Bloom from the mip chain.
 vec3 glow=vec3(0.);for(int k=0;k<3;k++){float L=min(maxLod.x,3.+float(k)*1.25);float s=exp2(L)*.6/float(textureSize(road,0).y)*res.y/unit;glow+=(view(p+vec2(s,s),L)+view(p+vec2(-s,s),L)+view(p+vec2(s,-s),L)+view(p+vec2(-s,-s),L))*.25;}
 col+=glow*(.055+.05*mist);
 if(best.z>0.){
  float l=1.-best.z,bend=.30;vec2 at=p-best.xy*bend*(.55+.45*l);float L=clamp(log2(bend/best.w)-.6,1.,5.);
  vec3 inside=view(at,L)*1.12+view(at,L+1.5)*.25;inside*=mix(1.,.22,smoothstep(.55,1.,l));
  float hi=smoothstep(.34,.0,length(best.xy-vec2(-.34,.42)));inside+=hi*(view(p+vec2(0.,.25),maxLod.x-1.5)*1.1+.012);
  col=mix(col,inside,smoothstep(0.,.16,best.z));}
 // Quiet band behind the lyrics, so they read on bright traffic too.
 vec2 band=vec2(p.x/(half2.x*.95),(p.y-textBand)/.21);band*=band;col*=1.-.45*exp(-band.y)*exp(-band.x*band.x);
 // Cabin: windshield frame, dashboard with its soft top edge, lamps sweeping light over it.
 float top=half2.y-.012-.020*pow(abs(p.x)/half2.x,2.),pillar=half2.x-.006-(half2.y-p.y)*.018;float frame=max(smoothstep(-.010,.012,p.y-top),smoothstep(-.012,.014,abs(p.x)-pillar));
 float hump=(p.x+half2.x*.52)/(half2.x*.26);hump*=hump;float edge=-half2.y+dash-.030*p.x*p.x/(half2.x*half2.x)+.010*exp(-hump*hump);float under=smoothstep(.0035,-.0035,p.y-edge),depth=max(edge-p.y,0.);
 float pores=vnoise(p*260.,99999.)*.6+vnoise(p*130.,99999.)*.4;
 vec3 lamp=vec3(1.,.60,.28)*interior+vec3(.36,.30,.38)*dawn*.55;
 vec3 board=vec3(.0040,.0044,.0056)+lamp*(.030*exp(-depth*26.)+.006)*(.72+.5*pores)+view(vec2(p.x,edge+.10),maxLod.x-1.)*.10*exp(-depth*60.);
 col=mix(col,board,under);col=mix(col,vec3(.0022,.0024,.0032)+lamp*.002,frame);
 float v=dot(p/half2,p/half2);col*=1.-.30*smoothstep(.45,1.9,v);
 vec3 c=tone(col);c=pow(c,vec3(1./2.2));
 // Print: cool shadows, warm lights, fine grain that changes with every film frame.
 float y=dot(c,vec3(.3,.6,.1));c+=mix(vec3(-.008,.002,.014),vec3(.014,.003,-.014),smoothstep(.05,.7,y));c=mix(vec3(y),c,1.06);
 float grain=hash3(vec3(gl_FragCoord.xy,floor(time*24.))).x-.5;c+=grain*(.026-.012*y);
 o=vec4(clamp(c,0.,1.),1.);
}`;

// ---- One GL context for every instance: the editor, the picker's thumbnails and the renderer reuse it.
let shared=null;
function compile(gl,vs,fs){
 const program=gl.createProgram();
 for(const [type,source] of [[gl.VERTEX_SHADER,vs],[gl.FRAGMENT_SHADER,fs]]){const shader=gl.createShader(type);gl.shaderSource(shader,source);gl.compileShader(shader);if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS)&&!gl.isContextLost())throw Error('장면 셰이더 오류: '+gl.getShaderInfoLog(shader));gl.attachShader(program,shader);}
 gl.bindAttribLocation(program,0,'corner');gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS)&&!gl.isContextLost())throw Error('장면 셰이더 오류: '+gl.getProgramInfoLog(program));
 const at={};return {program,at:name=>name in at?at[name]:at[name]=gl.getUniformLocation(program,name)};
}
function renderer(){
 if(shared&&!shared.gl.isContextLost())return shared;
 const canvas=layer(16,16),gl=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:false,powerPreference:'high-performance'});
 if(!gl||!gl.getExtension('EXT_color_buffer_float')&&!gl.getExtension('EXT_color_buffer_half_float'))throw Error('이 장면은 그래픽 카드의 WebGL2가 필요합니다. 그래픽 드라이버를 확인하세요.');
 const road=compile(gl,QUAD,ROAD),sprite=compile(gl,SPRITE_V,SPRITE_F),glass=compile(gl,QUAD,GLASS);
 const corners=gl.createBuffer(),quad=gl.createVertexArray(),batch=gl.createVertexArray(),data=gl.createBuffer(),values=new Float32Array(MAX_SPRITES*STRIDE);
 gl.bindBuffer(gl.ARRAY_BUFFER,corners);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),gl.STATIC_DRAW);
 for(const vao of [quad,batch]){gl.bindVertexArray(vao);gl.bindBuffer(gl.ARRAY_BUFFER,corners);gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);}
 gl.bindBuffer(gl.ARRAY_BUFFER,data);gl.bufferData(gl.ARRAY_BUFFER,values.byteLength,gl.DYNAMIC_DRAW);
 for(const [name,size,offset] of [['box',4,0],['color',4,4],['info',3,8]]){const at=gl.getAttribLocation(sprite.program,name);gl.enableVertexAttribArray(at);gl.vertexAttribPointer(at,size,gl.FLOAT,false,STRIDE*4,offset*4);gl.vertexAttribDivisor(at,1);}
 gl.bindVertexArray(null);
 return shared={canvas,gl,road,sprite,glass,quad,batch,data,values,texture:gl.createTexture(),frame:gl.createFramebuffer(),tw:0,th:0};
}

export default function rainhighway(input){
 const base=sceneBase(input,{hue:30}),{width:W,height:H,portrait,u}=base;
 const F=portrait?1.55:1.22,horizon=portrait?.52:.45,DASH=portrait?.17:.135;
 const TEXT=portrait?{y:H*.675,w:W*.84,size:u*.053,maxH:H*.10,gap:u*.046}:{y:H*.632,w:W*.80,size:u*.048,maxH:H*.14,gap:u*.038};
 const measure=layer(8,8).getContext('2d'),blocks=new Map(),shadows=new Map();
 // A long headline (song title and credit) gets tighter and smaller on one line, then breaks into two; "제목 | 표기" breaks at the bar.
 const headline=(()=>{const value=base.headline;if(!value)return null;const full=u*(portrait?.039:.034),room=W*(portrait?.86:.8),fits=(lines,size,spacing)=>{setFont(measure,600,size,spacing);return lines.every(line=>measure.measureText(line).width<=room);};
  for(const [k,spacing] of [[1,.16],[1,.08],[.88,.06]])if(fits([value],full*k,spacing))return {lines:[value],font:full*k,spacing,lineHeight:1.5};
  const cut=value.split(/\s*[|｜]\s*/).filter(Boolean),words=value.split(/\s+/);let lines=cut.length===2?cut:[value];
  if(cut.length!==2&&words.length>1){setFont(measure,600,full,.06);let best=Infinity;for(let n=1;n<words.length;n++){const pair=[words.slice(0,n).join(' '),words.slice(n).join(' ')],width=Math.max(...pair.map(line=>measure.measureText(line).width));if(width<best){best=width;lines=pair;}}}
  let k=1;while(k>.55&&!fits(lines,full*k,.06))k-=.03;setFont(measure,600,full*k,.06);return {lines:lines.map(line=>ellipsize(measure,line,room)),font:full*k,spacing:.06,lineHeight:1.5};})();

 // Apartment towers along the horizon: fixed directions, window by window.
 const r=random(hash('rainhighway-city')),towers=[];
 for(let a=-1.5;a<1.5;){const wide=.030+r()*.045,floors=5+Math.floor(r()*11),cols=3+Math.floor(r()*4);const windows=[];
  for(let f=0;f<floors;f++)for(let c=0;c<cols;c++)if(r()<.46)windows.push({x:(c+.5)/cols-.5,y:(f+.6)/(floors+.6),warm:r(),on:r(),power:.4+r()*.9});
  towers.push({a:a+wide/2,wide,tall:.012+floors*.0062,windows,beacon:floors>12});a+=wide+(r()<.45?.004+r()*.012:.05+r()*.16);}
 const ahead=[{x:0,z:46,sway:9,rate:.11,phase:1.1},{x:-3.5,z:78,sway:17,rate:.075,phase:.2},{x:3.5,z:112,sway:20,rate:.09,phase:3.8},{x:0,z:150,sway:15,rate:.06,phase:5.1}];

 /** How the song moves: loudness smoothed over some seconds against the song's own range (0 quiet … 1 loud). */
 const curves=new Map();
 function loudness(i,local,duration){
  const analysis=input.analyses?.[i];if(!analysis||!(duration>1))return .35;
  let curve=curves.get(i);
  if(!curve||curve.analysis!==analysis){
   const step=Math.max(1,duration/300),raw=[];for(let t=0;t<=duration;t+=step){let sum=0;for(const d of [.1,.5]){const bins=frameAt(analysis,Math.min(t+d*step,duration),base.fps)?.bins;if(bins)for(let b=8;b<64;b++)sum+=bins[b]/112;}raw.push(sum);}
   const reach=Math.max(1,Math.round(4/step)),soft=raw.map((_,n)=>{let sum=0,w=0;for(let k=-reach;k<=reach;k++){const v=raw[n+k];if(v===undefined)continue;const g=1+Math.cos(Math.PI*k/(reach+1));sum+=v*g;w+=g;}return sum/w;});
   const sorted=[...soft].sort((a,b)=>a-b),lo=sorted[Math.floor(sorted.length*.2)],hi=sorted[Math.floor(sorted.length*.88)];
   curve={analysis,step,values:soft.map(v=>clamp((v-lo)/Math.max(.02,hi-lo),0,1))};curves.set(i,curve);
  }
  const at=local/curve.step,n=Math.floor(at),last=curve.values.length-1;return lerp(curve.values[clamp(n,0,last)],curve.values[clamp(n+1,0,last)],at-n);
 }
 const smooth=(a,b,x)=>{x=clamp((x-a)/(b-a),0,1);return x*x*(3-2*x);};
 function mood(i,local,duration){
  const open=smooth(.35,.9,loudness(i,local,duration)),dawn=duration>40?smooth(.80,.97,local/duration):0;
  return {open,dawn,rain:clamp(lerp(.92,.46,open)*(1-dawn*.86),0,1)};
 }

 function sprites(g,view,t,m){
  const v=g.values;let n=0;const {rw,rh,unit,vx,vy,curve,pan}=view,f=unit*F;
  const push=(x,y,hw,hh,cr,cg,cb,ca,kind,p1=0,p2=0)=>{if(n>=MAX_SPRITES||x+hw<0||x-hw>rw||y+hh<0||y-hh>rh)return;const o=n++*STRIDE;v[o]=x;v[o+1]=y;v[o+2]=hw;v[o+3]=hh;v[o+4]=cr;v[o+5]=cg;v[o+6]=cb;v[o+7]=ca;v[o+8]=kind;v[o+9]=p1;v[o+10]=p2;};
  const sx=(X,Z)=>vx+f*(X/Z+curve*Z),sy=(Y,Z)=>vy+f*(Y-CAM)/Z,blur=Z=>unit*(.0062+.055/Math.max(Z,8));
  /** A light, its veil, its trail across the frame during the exposure, and its streak on the road. */
  const light=(X,Y,Z,c,power,{speed=SPEED,streak=1,veil=1,size=1}={})=>{
   if(Z<3)return;const x=sx(X,Z),y=sy(Y,Z),rad=blur(Z)*size,air=Math.exp(-Z*.0035),k=power*air;
   const z2=Math.max(2.5,Z-speed/70),dx=Math.abs(sx(X,z2)-x)/2,dy=Math.abs(sy(Y,z2)-y)/2,spread=rad*rad/((rad+dx)*(rad+dy));
   if(streak){const foot=vy-f*CAM/Z,deep=f*(Y+CAM)/Z,tall=Math.max(rad*2,deep*.62);push(x,foot-tall*.55,rad*2.1+f*.10/Z,tall,c[0]*k*.105*streak,c[1]*k*.105*streak,c[2]*k*.105*streak,0,1);}
   if(veil)push(x,y,rad*9,rad*9,c[0]*k*.030*veil,c[1]*k*.030*veil,c[2]*k*.030*veil,0,2);
   push(x,y,rad+dx,rad+dy,c[0]*k*spread,c[1]*k*spread,c[2]*k*spread,0,0,0,X);
  };
  // City: towers as dark shapes with lit windows, more of them awake when the song opens.
  const night=1-m.dawn;
  for(const w of towers){const x=vx+f*(w.a+pan),tall=f*w.tall,wide=f*w.wide/2;if(x+wide<-20||x-wide>rw+20)continue;const base0=vy+f*.012;
   push(x,base0+tall/2,wide,tall/2+f*.004,lerp(.006,.060,m.dawn),lerp(.007,.055,m.dawn),lerp(.011,.080,m.dawn),1,3,unit*.004);
   for(const q of w.windows){const lit=smooth(q.on*.75,q.on*.75+.15,.30+m.open*.62)*(.08+.92*night);if(lit<=.01)continue;const p=.42*q.power*lit,rad=unit*.0036;const c=q.warm<.62?[1,.68,.36]:q.warm<.88?[.86,.92,1]:[.55,.75,1];
    push(x+q.x*wide*1.8,base0+q.y*tall,rad,rad,c[0]*p,c[1]*p,c[2]*p,0,0,0,q.on*6);}
   if(w.beacon){const p=1.5*Math.pow(.5+.5*Math.sin(t*2.1+w.a*9),6)*night;push(x,base0+tall+f*.004,unit*.0045,unit*.0045,p,p*.10,p*.07,0,0);}}
  // Everything with a place on the road, far to near.
  const items=[],travel=t*SPEED,off=travel%LAMP_GAP,power=lerp(1,.18,m.dawn);
  for(let k=0;k<9;k++){items.push([k*LAMP_GAP+LAMP_GAP-off,'lamp',6.2,8.4]);items.push([(k+.5)*LAMP_GAP+LAMP_GAP-off,'lamp',-16,-18.4]);}
  // Oncoming traffic: evenly spaced slots moving towards us, each slot a deterministic car or a gap.
  const closing=SPEED+24,gap=58,run=t*closing;for(let k=Math.floor(run/gap);k<Math.floor(run/gap)+7;k++){const z=(k+1)*gap-run,h=hash('car'+k),a=(h%1000)/1000,b=(h>>>10)%1000/1000;if(a<.30)continue;items.push([z+b*30,'oncoming',b<.5?-8.9:-12.4,b,a]);}
  for(const c of ahead)items.push([c.z+c.sway*Math.sin(t*c.rate+c.phase),'ahead',c.x+.18*Math.sin(t*.31+c.phase),c]);
  items.sort((a,b)=>b[0]-a[0]);
  for(const it of items){const Z=it[0];if(Z<3||Z>420)continue;
   if(it[1]==='lamp'){const [,,X,post]=it,x=sx(post,Z),dim=.010*Math.exp(-Z*.01),e=lerp(dim,.028,m.dawn),foot=sy(0,Z),head=sy(9.2,Z),thick=Math.max(unit*.0010,f*.06/Z);
    push(x,(foot+head)/2,thick+unit*.0014,(head-foot)/2,e*1.1,e*.9,e*.8,Math.exp(-Z*.005),3,unit*.002);push((x+sx(X,Z))/2,head,Math.abs(x-sx(X,Z))/2,Math.max(unit*.001,f*.05/Z)+unit*.001,e*1.1,e*.9,e*.8,.8*Math.exp(-Z*.006),3,unit*.002);
    light(X,9,Z,[1,.55,.21],8.5*power,{size:1.12,streak:X>0?1.15:.6});}
   else if(it[1]==='oncoming'){const X=it[2],c=it[3]<.35?[1,.86,.64]:[.86,.93,1],p=(4.2+it[4]*3)*lerp(1,.6,m.dawn);for(const side of [-.68,.68])light(X+side,.72,Z,c,p,{speed:closing,streak:1.25,veil:1.2});}
   else{const X=it[2],c=it[3],tone=lerp(.0055,.032,m.dawn),x=sx(X,Z),bottom=sy(.05,Z),top=sy(1.5,Z);
    const near=Math.exp(-Z*.02)*.02;push(x,(top+bottom)/2,f*.98/Z,(top-bottom)/2,tone+near,tone+near*.95,tone*1.15+near*.9,Math.exp(-Z*.0025),4,blur(Z)*.75);
    const brake=smooth(.72,.95,Math.sin(t*c.rate*2.3+c.phase*2)),p=2.1+brake*3.2;for(const side of [-.70,.70])light(X+side,.86,Z,[1,.055,.030],p,{speed:1,streak:2.2,veil:.9,size:.92});
    if(brake>.05)light(X,1.32,Z,[1,.07,.04],brake*2,{speed:1,streak:0,veil:0,size:.6});}
  }
  return n;
 }

 function paint(t,s,m){
  const g=renderer(),{gl,canvas}=g;if(canvas.width!==W||canvas.height!==H){canvas.width=W;canvas.height=H;}
  const scale=Math.min(1,810/u),rw=Math.max(2,Math.round(W*scale)),rh=Math.max(2,Math.round(H*scale)),unit=Math.min(rw,rh),levels=Math.floor(Math.log2(Math.max(rw,rh)))+1;
  gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,g.texture);
  if(g.tw!==rw||g.th!==rh){gl.deleteTexture(g.texture);g.texture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,g.texture);gl.texStorage2D(gl.TEXTURE_2D,levels,gl.RGBA16F,rw,rh);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
   gl.bindFramebuffer(gl.FRAMEBUFFER,g.frame);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,g.texture,0);g.tw=rw;g.th=rh;}
  const curve=.00034*Math.sin(t*.083)+.00016*Math.sin(t*.031+2),pan=-.11*Math.sin(t*.041)-.05*Math.sin(t*.017+1),travel=t*SPEED%WRAP;
  // The car's body follows the road very slightly.
  const vx=rw/2+unit*(.004*Math.sin(t*.47)+.002*Math.sin(t*1.13)),vy=rh*(1-horizon)+unit*(.0016*Math.sin(t*2.3)+.0010*Math.sin(t*5.1+1));
  const view={rw,rh,unit,vx,vy,curve,pan},night=lerp(1,.18,m.dawn);
  gl.bindFramebuffer(gl.FRAMEBUFFER,g.frame);gl.viewport(0,0,rw,rh);gl.disable(gl.BLEND);
  gl.useProgram(g.road.program);gl.uniform2f(g.road.at('res'),rw,rh);gl.uniform2f(g.road.at('vp'),vx,vy);
  for(const [name,value] of [['unit',unit],['focal',F],['travel',travel],['curve',curve],['dawn',m.dawn],['city',m.open],['lampPower',night],['wet',.55+.45*Math.min(1,m.rain*1.6)]])gl.uniform1f(g.road.at(name),value);
  gl.bindVertexArray(g.quad);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
  const count=sprites(g,view,t,m);gl.useProgram(g.sprite.program);gl.uniform2f(g.sprite.at('res'),rw,rh);gl.uniform2f(g.sprite.at('vp'),vx,vy);
  for(const [name,value] of [['unit',unit],['focal',F],['travel',travel],['curve',curve]])gl.uniform1f(g.sprite.at(name),value);
  gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);gl.bindBuffer(gl.ARRAY_BUFFER,g.data);gl.bufferSubData(gl.ARRAY_BUFFER,0,g.values,0,count*STRIDE);gl.bindVertexArray(g.batch);gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,count);gl.disable(gl.BLEND);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.viewport(0,0,W,H);gl.useProgram(g.glass.program);gl.uniform2f(g.glass.at('res'),W,H);gl.uniform1i(g.glass.at('road'),0);
  gl.uniform2f(g.glass.at('maxLod'),levels-3,0);
  for(const [name,value] of [['unit',u],['time',t],['rain',m.rain],['dash',DASH],['interior',interior(t)*night],['exposure',lerp(2.5,1.42,m.dawn)*s.show],['dawn',m.dawn],['seed',3],['textBand',(H/2-TEXT.y)/u]])gl.uniform1f(g.glass.at(name),value);
  gl.bindVertexArray(g.quad);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);gl.bindVertexArray(null);
  return canvas;
 }
 /** Light of the lamp passing over the car: rises as it comes, falls once it is behind. */
 const passing=t=>{const z=LAMP_GAP-(t*SPEED%LAMP_GAP);return z/LAMP_GAP;};
 const interior=t=>{const p=passing(t);return .22+.78*Math.exp(-Math.pow((p-.34)/.20,2));};

 const block=(text,size,maxH,weight)=>{const key=`${size}|${text}`;if(!blocks.has(key)){if(blocks.size>60)blocks.clear();const fit=(top,width)=>fitText(measure,text,{size:top,minSize:size*.58,weight,lineHeight:1.34,maxWidth:width,maxHeight:maxH,spacing:-.012,maxLines:2});let b=fit(size,TEXT.w);
  // Two lines of similar length instead of one word left over.
  if(b.lines.length>1)for(let w=TEXT.w*.96;w>TEXT.w*.5;w*=.96){const next=fit(b.font,w);if(next.font<b.font-.01||next.lines.length!==b.lines.length||next.lines.some(l=>l.endsWith('…')))break;b=next;}
  blocks.set(key,b);}return blocks.get(key);};
 /** Soft dark halo behind a text block, kept per line of text. */
 const halo=(key,b)=>{if(!shadows.has(key)){if(shadows.size>14)shadows.delete(shadows.keys().next().value);const pad=Math.ceil(b.font*.6),c=layer(TEXT.w+pad*2,b.height+pad*2),q=c.getContext('2d');q.filter=`blur(${b.font*.16}px)`;drawBlock(q,b,c.width/2,pad,{color:'rgba(2,5,12,.85)',align:'center'});q.filter=`blur(${b.font*.035}px)`;drawBlock(q,b,c.width/2,pad+b.font*.03,{color:'rgba(2,5,12,.55)',align:'center'});q.filter='none';shadows.set(key,{c,pad});}return shadows.get(key);};
 function words(ctx,b,cy,alpha,t,scale=1){
  if(alpha<=.004)return;const h=halo(`${b.font}|${b.lines.join('/')}`,b);
  ctx.save();ctx.translate(W/2,cy);ctx.scale(scale,scale);ctx.globalAlpha=alpha*Math.min(1,alpha*1.7);ctx.drawImage(h.c,-h.c.width/2,-b.height/2-h.pad);
  // The passing lamp glides over the letters as warm light.
  const x=lerp(W*.65,-W*.65,clamp((.62-passing(t))/.55,0,1)),fill=ctx.createLinearGradient(x-W*.22,0,x+W*.22,0);fill.addColorStop(0,'#eef1f6');fill.addColorStop(.5,'#ffd9a4');fill.addColorStop(1,'#eef1f6');
  drawBlock(ctx,b,0,-b.height/2,{color:fill,align:'center',alpha});ctx.restore();
 }
 /** Lyrics rising like a slow roll: the sung line full and bright, sung ones drifting up and out, the next ones waiting below. */
 const timed=new Map();
 function lyrics(ctx,s,t){
  const {local}=s;if(!timed.has(s.i))timed.set(s.i,(s.track.cues||[]).filter(c=>Number.isFinite(c.start)&&String(c.text||'').trim()).sort((a,b)=>a.start-b.start));
  const cues=timed.get(s.i);if(!cues.length)return;
  // Each line glides into place around its start; quick lines get a shorter glide.
  let n=-1;const glide=k=>k?Math.min(.42,(cues[k].start-cues[k-1].start)*.45):.42;while(n+1<cues.length&&cues[n+1].start-glide(n+1)<=local)n++;
  const pos=n<0?-1:n-1+smooth(cues[n].start-glide(n),cues[n].start+glide(n)*.7,local);
  // The roll leaves during long instrumental passages, so the road has the picture to itself.
  const k=clamp(Math.floor(pos+.5),0,cues.length-1),line=cues[k],after=cues[k+1]?.start??Infinity,end=Math.min(Number.isFinite(line.end)&&line.end>line.start?line.end:line.start+5,after);
  let show=local<cues[0].start?smooth(cues[0].start-2.4,cues[0].start-1,local):1;if(local>end&&after-end>6)show=Math.max(1-smooth(end+1,end+2.4,local),smooth(after-2.4,after-1,local));
  show*=s.exit;if(show<=.004)return;
  const at=j=>block(cues[j].text,TEXT.size,TEXT.maxH,600),step=j=>(at(j).height+at(j+1).height)/2+TEXT.gap,from=Math.floor(pos),part=pos-from;
  const between=j=>j>=0&&j+1<cues.length?step(j):TEXT.size*1.34+TEXT.gap;
  let y=TEXT.y-part*between(from);const rows=[];
  for(let j=from,top=y;j>=from-3;j--){rows.push([j,top]);top-=between(j-1);}
  for(let j=from+1,top=y+between(from);j<=from+4;j++){rows.push([j,top]);top+=between(j);}
  const reach=portrait?H*.20:H*.235,below=portrait?H*.185:H*.205;
  for(const [j,cy] of rows){if(j<0||j>=cues.length)continue;const near=clamp(1-Math.abs(j-pos),0,1),e=near*near*(3-2*near),d=cy-TEXT.y,fade=1-smooth(.35,1,d<0?-d/reach:d/below);words(ctx,at(j),cy,show*fade*lerp(d<0?.52:.60,1,e),t,lerp(.80,1,e));}
 }

 function draw(ctx,time){
  const s=base.at(time),{t,local}=s,m=mood(s.i,local,s.duration);
  ctx.drawImage(paint(t,s,m),0,0);
  const first=(s.track.cues||[]).find(c=>Number.isFinite(c.start))?.start??Infinity;
  // Opening title while the car drives and nobody sings yet.
  const until=Math.min(first-2.2,local<first?8:0);if(until>2.2){const a=clamp((local-.9)/1.3,0,1)*clamp((until-local)/.9,0,1);if(a>0)words(ctx,block(s.track.title||'',TEXT.size*1.35,TEXT.maxH,600),TEXT.y,a*a*(3-2*a),t);}
  lyrics(ctx,s,t);
  if(headline){const size=headline.font,step=size*headline.lineHeight,top=H*(portrait?.075:.085)-step*(headline.lines.length-1)*(portrait?.25:.5);setFont(ctx,600,size,headline.spacing);ctx.textAlign='center';ctx.textBaseline='middle';
   headline.lines.forEach((line,n)=>{const y=top+n*step;ctx.globalAlpha=.55*s.show;ctx.fillStyle='#02050c';ctx.fillText(line,W/2+size*.08,y+size*.07);ctx.globalAlpha=.88*s.show;ctx.fillStyle='#f1ece2';ctx.fillText(line,W/2+size*.08,y);});ctx.globalAlpha=1;}
  // On the dashboard: song, progress and the measured spectrum, dim like instruments.
  const pad=W*(portrait?.09:.055),by=H-u*(portrait?.062:.040),size=u*(portrait?.026:.0215);ctx.textAlign='left';setFont(ctx,600,size,.02);ctx.textBaseline='alphabetic';
  ctx.globalAlpha=.72*s.show;ctx.fillStyle='#e9d9c0';const name=ellipsize(ctx,s.track.title||'',W*(portrait?.46:.36));ctx.fillText(name,pad,by);
  const bw=W*(portrait?.46:.24),bar=Math.max(1.5,u*.0022),bt=by+size*.72;ctx.globalAlpha=.20*s.show;ctx.fillRect(pad,bt,bw,bar);ctx.globalAlpha=.80*s.show;ctx.fillStyle='#ffb765';ctx.fillRect(pad,bt,bw*s.progress,bar);ctx.globalAlpha=1;
  if(s.frame&&s.show>.05){const sw=W*(portrait?.28:.17),sh=u*.044;drawSpectrum(ctx,{kind:base.options.spectrum,bins:s.frame.bins,waveform:s.frame.waveform,color:base.options.color,tint:[255,190,112],alpha:.62*s.show,amp:.9,x:W-pad-sw,y:bt+bar-sh,width:sw,height:sh});}
 }
 return {draw,duration:base.total};
}
