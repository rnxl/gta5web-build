"""Opt-in diagnostic road spawn using the exact recovered engine native."""
from runtime_adapters import once


def adapt_road_spawn(worker):
    original = '''                setVector(ptr,[pos[0]+dir[0]*5,pos[1]+dir[1]*5,pos[2]+0.5]);
                const vehicle=ex.trainer_create_vehicle(model,ptr,ex.trainer_heading(ped),0,0,0);'''
    replacement = '''                let spawnHeading=ex.trainer_heading(ped);
                if(value===2){
                  // This native receives a padded scrVector but writes a packed
                  // 16-byte Vector3 plus a separate float heading. Scratch does
                  // not overlap telemetry, wallet, or padded player vectors.
                  if(typeof ex.trainer_closest_vehicle_node!=='function'){ex.trainer_release_model(model);throw Error('Road-node native is unavailable in this engine build.');}
                  const nodePtr=BigInt(block+768),nodeHeadingPtr=BigInt(block+784);
                  for(let i=0;i<4;i++)view.setFloat32(Number(nodePtr)+i*4,NaN,true);
                  view.setFloat32(Number(nodeHeadingPtr),NaN,true);
                  // Enabled land-road nodes; 256 (return heading) is set by the
                  // verified wrapper itself. Weight height differences by 3.
                  const found=ex.trainer_closest_vehicle_node(ptr,nodePtr,nodeHeadingPtr,0,3,0);
                  const road=[0,4,8].map(offset=>view.getFloat32(Number(nodePtr)+offset,true));
                  const heading=view.getFloat32(Number(nodeHeadingPtr),true);
                  if(found!==1||!road.every(Number.isFinite)||!Number.isFinite(heading)){
                    ex.trainer_release_model(model);throw Error('No valid nearby road node and heading are available.');
                  }
                  if(Math.hypot(road[0]-pos[0],road[1]-pos[1],road[2]-pos[2])>250){
                    ex.trainer_release_model(model);throw Error('The nearest valid road node is more than 250 meters away.');
                  }
                  setVector(ptr,[road[0],road[1],road[2]+0.5]);spawnHeading=heading;
                }else setVector(ptr,[pos[0]+dir[0]*5,pos[1]+dir[1]*5,pos[2]+0.5]);
                const vehicle=ex.trainer_create_vehicle(model,ptr,spawnHeading,0,0,0);'''
    return once(worker, original, replacement)
