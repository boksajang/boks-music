/** Shared WebGL2 pieces of the photographic scenes (rainhighway, harvest). */
export const NOISE=`
uvec3 pcg(uvec3 v){v=v*1664525u+1013904223u;v.x+=v.y*v.z;v.y+=v.z*v.x;v.z+=v.x*v.y;v^=v>>16u;v.x+=v.y*v.z;v.y+=v.z*v.x;v.z+=v.x*v.y;return v;}
vec3 hash3(vec3 p){return vec3(pcg(uvec3(ivec3(floor(p))+ivec3(70000))))/4294967295.;}
float vnoise(vec2 p,float wrapY){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
 float y0=mod(i.y,wrapY),y1=mod(i.y+1.,wrapY);
 return mix(mix(hash3(vec3(i.x,y0,7.)).x,hash3(vec3(i.x+1.,y0,7.)).x,f.x),mix(hash3(vec3(i.x,y1,7.)).x,hash3(vec3(i.x+1.,y1,7.)).x,f.x),f.y);}
`;
export const HEAD='#version 300 es\nprecision highp float;precision highp int;\n';
/** A full-frame quad from the `corner` attribute. */
export const QUAD=HEAD+'in vec2 corner;void main(){gl_Position=vec4(corner,0.,1.);}';
export function compile(gl,vs,fs){
 const program=gl.createProgram();
 for(const [type,source] of [[gl.VERTEX_SHADER,vs],[gl.FRAGMENT_SHADER,fs]]){const shader=gl.createShader(type);gl.shaderSource(shader,source);gl.compileShader(shader);if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS)&&!gl.isContextLost())throw Error('장면 셰이더 오류: '+gl.getShaderInfoLog(shader));gl.attachShader(program,shader);}
 gl.bindAttribLocation(program,0,'corner');gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS)&&!gl.isContextLost())throw Error('장면 셰이더 오류: '+gl.getProgramInfoLog(program));
 const at={};return {program,at:name=>name in at?at[name]:at[name]=gl.getUniformLocation(program,name)};
}
/** A WebGL2 context that can draw into half-float textures, or an explanation the user can act on. */
export function glContext(canvas){
 const gl=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:false,powerPreference:'high-performance'});
 if(!gl||!gl.getExtension('EXT_color_buffer_float')&&!gl.getExtension('EXT_color_buffer_half_float'))throw Error('이 장면은 그래픽 카드의 WebGL2가 필요합니다. 그래픽 드라이버를 확인하세요.');
 return gl;
}
